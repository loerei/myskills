#!/usr/bin/env node
// Host-side watcher coordinator for Gemini Task sessions.
// Combines:
//   - Queue-driven turn refills (`refill-handler.mjs`)
//   - On-demand & proactive GeminiConnector.exe restarts (`connector-manager.mjs`)
//   - Shared CDP automation (`cdp-client.mjs`)
//
// Layout:
//   <queueDir>/
//     ├── sessions/<convoId>.json   # Active session registry {"convoId":"...","url":"..."}
//     ├── <convoId>-<nonce>.json    # Requests: action="refill" (default) | "restart_connector"
//     └── failed/                   # Quarantined failed/invalid requests
//
// Zero external dependencies (requires Node.js 22+ with global fetch & WebSocket).

import fs from "node:fs";
import path from "node:path";
import { log, sleep } from "./cdp-client.mjs";
import { createConnectorManager } from "./connector-manager.mjs";
import { createRefillHandler } from "./refill-handler.mjs";

const DEFAULT_GEMINI_LOG = path.join(
  process.env.LOCALAPPDATA || "",
  "Google",
  "Gemini",
  "logs",
  "gemini.log"
);

function parseArgs(argv) {
  const opts = {
    dir: "D:\\tmp\\gemini-refill-queue",
    port: 9222,
    maxRefills: 30,
    minIntervalMs: 5000,
    pollMs: 1000,
    idleDebounceMs: 1500,
    waitTimeoutMs: 180000,
    connectorMaxAgeMin: 30,
    connectorIdleGraceMs: 300000,
    connectorSettleMs: 60000,
    connectorCooldownMs: 30000,
    geminiLogPath: DEFAULT_GEMINI_LOG,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${a}`);
      }
      return argv[++i];
    };
    if (a === "--dir") opts.dir = next();
    else if (a === "--port") opts.port = Number(next());
    else if (a === "--max-refills") opts.maxRefills = Number(next());
    else if (a === "--min-interval") opts.minIntervalMs = Number(next());
    else if (a === "--poll-ms") opts.pollMs = Number(next());
    else if (a === "--idle-debounce-ms") opts.idleDebounceMs = Number(next());
    else if (a === "--wait-timeout-ms") opts.waitTimeoutMs = Number(next());
    else if (a === "--connector-max-age-min") opts.connectorMaxAgeMin = Number(next());
    else if (a === "--connector-idle-grace-ms") opts.connectorIdleGraceMs = Number(next());
    else if (a === "--connector-settle-ms") opts.connectorSettleMs = Number(next());
    else if (a === "--connector-cooldown-ms") opts.connectorCooldownMs = Number(next());
    else if (a === "--gemini-log") opts.geminiLogPath = next();
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node refill-watcher.mjs [--dir <path>] [--port 9222] [--max-refills 30] [--min-interval 5000] [--poll-ms 1000] [--idle-debounce-ms 1500] [--wait-timeout-ms 180000] [--connector-max-age-min 30] [--connector-idle-grace-ms 300000] [--connector-settle-ms 60000] [--connector-cooldown-ms 30000] [--gemini-log <path>]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const failedDir = path.join(opts.dir, "failed");
const sessionsDir = path.join(opts.dir, "sessions");
const lockPath = path.join(opts.dir, ".watcher.lock");
fs.mkdirSync(opts.dir, { recursive: true });
fs.mkdirSync(failedDir, { recursive: true });
fs.mkdirSync(sessionsDir, { recursive: true });

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function acquireInstanceLock(filePath) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = fs.openSync(filePath, "wx");
      try {
        fs.writeFileSync(
          fd,
          `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
          "utf8"
        );
      } finally {
        fs.closeSync(fd);
      }
      return { ok: true };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }

    let raw = "";
    let ageMs = 0;
    try {
      raw = fs.readFileSync(filePath, "utf8");
      ageMs = Date.now() - fs.statSync(filePath).mtimeMs;
    } catch {
      continue;
    }

    let existingPid = null;
    try {
      const parsed = JSON.parse(raw);
      if (Number.isInteger(parsed?.pid) && parsed.pid > 0) {
        existingPid = parsed.pid;
      }
    } catch {
      if (ageMs < 2000) {
        await sleep(100);
        continue;
      }
    }

    if (existingPid !== null && isPidAlive(existingPid)) {
      return { ok: false, pid: existingPid };
    }

    try {
      fs.unlinkSync(filePath);
      if (existingPid !== null) {
        log(`Removed stale lock from exited PID ${existingPid}`);
      }
    } catch {
      // Another instance removed or replaced it; retry.
    }
  }
  return { ok: false, pid: null };
}

function releaseInstanceLock(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed?.pid === process.pid) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore missing or concurrently replaced lock.
  }
}

const lockResult = await acquireInstanceLock(lockPath);
if (!lockResult.ok) {
  const holder = lockResult.pid !== null ? `PID ${lockResult.pid}` : "another process";
  log(`ABORT another watcher is already running for ${opts.dir} (${holder}, lock=${lockPath})`);
  process.exit(1);
}
process.on("exit", () => releaseInstanceLock(lockPath));

function moveToFailed(filePath, reason) {
  const base = path.basename(filePath);
  const dest = path.join(failedDir, `${Date.now()}-${base}`);
  try {
    if (fs.existsSync(filePath)) {
      fs.renameSync(filePath, dest);
    }
    fs.writeFileSync(`${dest}.err.txt`, `${reason}\n`, "utf8");
  } catch (err) {
    log(`ERROR moving failed file ${base}: ${err.message}`);
  }
  log(`FAILED ${base} -> failed/${path.basename(dest)} (${reason})`);
}

const refillHandler = createRefillHandler({ opts, moveToFailed });
const connectorManager = createConnectorManager({
  opts,
  sessionsDir,
  moveToFailed,
});

const inFlightConvos = new Set();
const inFlightFiles = new Set();

function scanQueue() {
  let entries;
  try {
    entries = fs.readdirSync(opts.dir, { withFileTypes: true });
  } catch (err) {
    log(`ERROR reading queue dir: ${err.message}`);
    return;
  }

  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith("."))
    .map((e) => path.join(opts.dir, e.name))
    .sort((a, b) => {
      try {
        return fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs;
      } catch {
        return 0;
      }
    });

  for (const filePath of files) {
    if (inFlightFiles.has(filePath)) continue;

    let raw;
    let payload;
    try {
      raw = fs.readFileSync(filePath, "utf8");
      if (!raw.trim()) continue; // still being written
      payload = JSON.parse(raw);
    } catch (err) {
      try {
        const ageMs = Date.now() - fs.statSync(filePath).mtimeMs;
        if (ageMs < 1000) continue;
      } catch {
        continue;
      }
      moveToFailed(filePath, `Invalid JSON: ${err.message}`);
      continue;
    }

    if (
      !payload ||
      typeof payload.convoId !== "string" ||
      !payload.convoId.trim() ||
      typeof payload.nonce !== "string" ||
      !payload.nonce.trim()
    ) {
      moveToFailed(filePath, "Missing required string fields: convoId, nonce");
      continue;
    }

    const convoId = payload.convoId.trim();
    const nonce = payload.nonce.trim();
    const action =
      typeof payload.action === "string" ? payload.action.trim() : "refill";

    if (action === "restart_connector") {
      inFlightFiles.add(filePath);
      connectorManager
        .enqueueRestartRequest(filePath, { ...payload, convoId, nonce })
        .catch((err) => moveToFailed(filePath, err.message))
        .finally(() => {
          inFlightFiles.delete(filePath);
        });
      continue;
    }

    if (action !== "refill") {
      moveToFailed(filePath, `Unknown action: ${action}`);
      continue;
    }

    if (inFlightConvos.has(convoId)) continue; // serialize per convoId, parallelize across convoIds

    inFlightFiles.add(filePath);
    inFlightConvos.add(convoId);
    refillHandler
      .processRefillRequest(filePath, { ...payload, convoId, nonce })
      .catch((err) => moveToFailed(filePath, err.message))
      .finally(() => {
        inFlightFiles.delete(filePath);
        inFlightConvos.delete(convoId);
      });
  }
}

log(`Watching queue: ${opts.dir} (sessions: ${sessionsDir})`);
log(
  `CDP port: ${opts.port} | maxRefills/convo: ${opts.maxRefills} | minInterval: ${opts.minIntervalMs}ms | idleDebounce: ${opts.idleDebounceMs}ms`
);
log(
  `Connector bounce: maxAge=${opts.connectorMaxAgeMin}m (0=off) | idleGrace=${opts.connectorIdleGraceMs}ms | settle=${opts.connectorSettleMs}ms | cooldown=${opts.connectorCooldownMs}ms`
);

const queueTimer = setInterval(scanQueue, opts.pollMs);
const connectorTimer = setInterval(() => {
  connectorManager.checkProactiveBounce().catch((err) => {
    log(`WARN proactive bounce check failed: ${err.message}`);
  });
}, 15000);

scanQueue();
connectorManager.checkProactiveBounce().catch(() => {});

function shutdown() {
  clearInterval(queueTimer);
  clearInterval(connectorTimer);
  releaseInstanceLock(lockPath);
  log("Watcher stopped.");
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
