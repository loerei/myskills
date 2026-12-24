#!/usr/bin/env node
// Host-side watcher coordinator for Gemini Task sessions.
// Combines:
//   - Queue-driven turn refills (`refill-handler.mjs`)
//   - On-demand, proactive & external-respawn connector lifecycle (`connector-manager.mjs`)
//   - Durable atomic state persistence (`connector-state.mjs`)
//   - Shared CDP automation (`cdp-client.mjs`)
//   - Structured stderr + rotating NDJSON logger (`logger.mjs`)
//
// Zero external dependencies (requires Node.js 22+ with global fetch & WebSocket).

import fs from "node:fs";
import path from "node:path";
import { sleep } from "./cdp-client.mjs";
import {
  createConnectorManager,
  DEFAULT_RESTART_MODE,
  defaultGeminiAppPath,
  normalizeRestartMode,
} from "./connector-manager.mjs";
import { createConnectorStateStore } from "./connector-state.mjs";
import { createLogger, normalizeLevel } from "./logger.mjs";
import { createRefillHandler } from "./refill-handler.mjs";
import { createSentinelMonitor } from "./sentinel-monitor.mjs";

function normalizeWatchMode(raw) {
  const mode = String(raw ?? "vm").trim().toLowerCase();
  if (mode !== "auto" && mode !== "vm" && mode !== "local") {
    throw new Error(`Invalid watch mode "${raw}". Expected one of: auto, vm, local.`);
  }
  return mode;
}

const DEFAULT_GEMINI_LOG = path.join(
  process.env.LOCALAPPDATA || "",
  "Google",
  "Gemini",
  "logs",
  "gemini.log"
);

function printUsage(stream = process.stdout) {
  stream.write(
    [
      "Usage: node refill-watcher.mjs [options]",
      "  --dir <path>                        Queue directory (default: D:\\tmp\\gemini-refill-queue)",
      "  --port <n>                          Brave CDP port (default: 9222)",
      "  --max-refills <n>                   Max refills per convoId (default: 30)",
      "  --min-interval <ms>                 Min interval between refills per convoId (default: 5000)",
      "  --poll-ms <ms>                      Queue poll interval (default: 1000)",
      "  --idle-debounce-ms <ms>             Tab idle debounce before refill send (default: 1500)",
      "  --wait-timeout-ms <ms>              Max wait for tab idle (default: 180000)",
      "  --watch-mode <auto|vm|local>        Session handling mode (default: vm)",
      "  --sentinel-poll-ms <ms>             CDP sentinel scan interval for VM sessions (default: 5000)",
      "  --sentinel-refill-message <text>    Override refill message sent on VM sentinel detection",
      "  --restart-mode <app|connector>      Restart full Gemini.exe or connector sidecar only (default: connector)",
      "  --gemini-app <path>                 Path to Gemini desktop launcher stub (default: %LOCALAPPDATA%\\Google\\Gemini\\Gemini.exe)",
      "  --connector-health-timeout-ms <ms>  Wait for respawn + pipe_connected (default: 45000 app / 30000 connector)",
      "  --connector-max-age-min <min>       Proactive bounce max age, 0=off (default: 30)",
      "  --connector-idle-grace-ms <ms>      Max wait for conversations=0 before forced bounce (default: 300000)",
      "  --connector-idle-debounce-ms <ms>   Min sustained conversations=0 before silent-timing kill (default: 30000)",
      "  --connector-settle-ms <ms>          Post-respawn settle wait before wake delivery (default: 60000)",
      "  --connector-cooldown-ms <ms>        Cooldown skipping repeat kill (default: 30000)",
      "  --idle-wake-warn-threshold <n>      Warn after N consecutive idle wakes (default: 4)",
      "  --max-unacked-wakes <n>             Pause wakes after N unacked restart wakes, 0=unlimited (default: 5)",
      "  --gemini-log <path>                 Path to Gemini desktop app gemini.log",
      "  --log-level <level>                 debug|info|warn|error|silent (default: info)",
      "  -v, --verbose, --debug              Alias for --log-level debug",
      "  -q, --quiet                         Alias for --log-level warn",
      "  --log-file <path|none>              NDJSON log path (default: <dir>/watcher.log; 'none' disables)",
      "  -h, --help                          Show this help message",
      "",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const opts = {
    dir: "D:\\tmp\\gemini-refill-queue",
    port: 9222,
    maxRefills: 30,
    minIntervalMs: 5000,
    pollMs: 1000,
    idleDebounceMs: 1500,
    waitTimeoutMs: 180000,
    watchMode: "vm",
    sentinelPollMs: 5000,
    sentinelRefillMessage: undefined,
    restartMode: DEFAULT_RESTART_MODE,
    geminiAppPath: defaultGeminiAppPath(),
    connectorHealthTimeoutMs: undefined,
    connectorMaxAgeMin: 30,
    connectorIdleGraceMs: 300000,
    connectorIdleDebounceMs: 30000,
    connectorSettleMs: 60000,
    connectorCooldownMs: 30000,
    idleWakeWarnThreshold: 4,
    maxUnackedWakes: 5,
    geminiLogPath: DEFAULT_GEMINI_LOG,
    logLevel: "info",
    logFile: null, // defaults to <dir>/watcher.log after parsing
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${a}`);
      }
      return argv[++i];
    };
    const nextNum = () => {
      const raw = next();
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        throw new Error(`Invalid non-negative number for ${a}: ${raw}`);
      }
      return num;
    };
    if (a === "--dir") opts.dir = next();
    else if (a === "--port") opts.port = nextNum();
    else if (a === "--max-refills") opts.maxRefills = nextNum();
    else if (a === "--min-interval") opts.minIntervalMs = nextNum();
    else if (a === "--poll-ms") opts.pollMs = nextNum();
    else if (a === "--idle-debounce-ms") opts.idleDebounceMs = nextNum();
    else if (a === "--wait-timeout-ms") opts.waitTimeoutMs = nextNum();
    else if (a === "--watch-mode") opts.watchMode = normalizeWatchMode(next());
    else if (a === "--sentinel-poll-ms") opts.sentinelPollMs = nextNum();
    else if (a === "--sentinel-refill-message") opts.sentinelRefillMessage = next();
    else if (a === "--restart-mode") opts.restartMode = normalizeRestartMode(next());
    else if (a === "--gemini-app") opts.geminiAppPath = next();
    else if (a === "--connector-health-timeout-ms") opts.connectorHealthTimeoutMs = nextNum();
    else if (a === "--connector-max-age-min") opts.connectorMaxAgeMin = nextNum();
    else if (a === "--connector-idle-grace-ms") opts.connectorIdleGraceMs = nextNum();
    else if (a === "--connector-idle-debounce-ms") opts.connectorIdleDebounceMs = nextNum();
    else if (a === "--connector-settle-ms") opts.connectorSettleMs = nextNum();
    else if (a === "--connector-cooldown-ms") opts.connectorCooldownMs = nextNum();
    else if (a === "--idle-wake-warn-threshold") opts.idleWakeWarnThreshold = nextNum();
    else if (a === "--max-unacked-wakes") opts.maxUnackedWakes = nextNum();
    else if (a === "--gemini-log") opts.geminiLogPath = next();
    else if (a === "--log-level") opts.logLevel = normalizeLevel(next());
    else if (a === "-v" || a === "--verbose" || a === "--debug") opts.logLevel = "debug";
    else if (a === "-q" || a === "--quiet") opts.logLevel = "warn";
    else if (a === "--log-file") opts.logFile = next();
    else if (a === "--help" || a === "-h") {
      printUsage(process.stdout);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`Error: ${err.message}\n`);
  printUsage(process.stderr);
  process.exit(2);
}

const failedDir = path.join(opts.dir, "failed");
const sessionsDir = path.join(opts.dir, "sessions");
const lockPath = path.join(opts.dir, ".watcher.lock");
const statePath = path.join(opts.dir, ".connector-state.json");
const logFile = opts.logFile === null ? path.join(opts.dir, "watcher.log") : opts.logFile;

fs.mkdirSync(opts.dir, { recursive: true });
fs.mkdirSync(failedDir, { recursive: true });
fs.mkdirSync(sessionsDir, { recursive: true });

const logger = createLogger({
  level: opts.logLevel,
  logFile,
});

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
        logger.info("lock", "Removed stale lock from exited PID", { pid: existingPid });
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
  logger.error("lock", "ABORT another watcher is already running", {
    dir: opts.dir,
    holder,
    lockPath,
  });
  process.exit(1);
}
process.on("exit", () => releaseInstanceLock(lockPath));

process.on("uncaughtException", (err) => {
  logger.error("process", "Uncaught exception", { err });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error("process", "Unhandled promise rejection", {
    err: reason instanceof Error ? reason : new Error(String(reason)),
  });
  process.exit(1);
});

function moveToFailed(filePath, reason) {
  const base = path.basename(filePath);
  const dest = path.join(failedDir, `${Date.now()}-${base}`);
  try {
    if (fs.existsSync(filePath)) {
      fs.renameSync(filePath, dest);
    }
    fs.writeFileSync(`${dest}.err.txt`, `${reason}\n`, "utf8");
  } catch (err) {
    logger.error("queue", "Failed moving bad request file", { file: base, err });
  }
  logger.warn("queue", "FAILED request quarantined", {
    file: base,
    dest: `failed/${path.basename(dest)}`,
    reason,
  });
}

const stateStore = createConnectorStateStore(statePath, logger);
const refillHandler = createRefillHandler({ opts, moveToFailed, logger });
const connectorManager = createConnectorManager({
  opts,
  sessionsDir,
  statePath,
  stateStore,
  moveToFailed,
  logger,
});

const inFlightConvos = new Set();
const inFlightFiles = new Set();
const sentinelMonitor = createSentinelMonitor({
  opts,
  sessionsDir,
  stateStore,
  refillHandler,
  inFlightConvos,
  logger,
});

function scanQueue() {
  let entries;
  try {
    entries = fs.readdirSync(opts.dir, { withFileTypes: true });
  } catch (err) {
    logger.error("queue", "Failed reading queue directory", { dir: opts.dir, err });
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
      if (opts.watchMode === "vm") {
        moveToFailed(
          filePath,
          "restart_connector is disabled in --watch-mode vm (pass --watch-mode local or auto to enable connector restarts)"
        );
        continue;
      }
      connectorManager.recordLocalActivity(convoId, "restart_request");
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
    if (opts.watchMode !== "vm") {
      connectorManager.recordLocalActivity(convoId, "refill_request");
    }
    refillHandler
      .processRefillRequest(filePath, { ...payload, convoId, nonce })
      .catch((err) => moveToFailed(filePath, err.message))
      .finally(() => {
        inFlightFiles.delete(filePath);
        inFlightConvos.delete(convoId);
      });
  }
}

logger.info("watcher", "Started", {
  pid: process.pid,
  dir: opts.dir,
  sessionsDir,
  statePath,
  logLevel: logger.level,
  logFile: logger.logFile ?? "disabled",
});
logger.info("watcher", "Config", {
  port: opts.port,
  watchMode: opts.watchMode,
  sentinelPollMs: opts.watchMode !== "local" ? opts.sentinelPollMs : undefined,
  maxRefills: opts.maxRefills,
  minIntervalMs: opts.minIntervalMs,
  idleDebounceMs: opts.idleDebounceMs,
  restartMode: opts.watchMode !== "vm" ? opts.restartMode : undefined,
  geminiAppPath:
    opts.watchMode !== "vm" && opts.restartMode === "app"
      ? opts.geminiAppPath
      : undefined,
  connectorMaxAgeMin: opts.watchMode !== "vm" ? opts.connectorMaxAgeMin : undefined,
  connectorIdleGraceMs: opts.connectorIdleGraceMs,
  connectorIdleDebounceMs: opts.connectorIdleDebounceMs,
  connectorSettleMs: opts.connectorSettleMs,
  connectorCooldownMs: opts.connectorCooldownMs,
  idleWakeWarnThreshold: opts.idleWakeWarnThreshold,
  maxUnackedWakes: opts.maxUnackedWakes,
});

const queueTimer = setInterval(scanQueue, opts.pollMs);
const connectorTimer =
  opts.watchMode !== "vm"
    ? setInterval(() => {
        connectorManager.checkProactiveBounce().catch((err) => {
          logger.warn("connector", "Proactive bounce tick failed", { err });
        });
      }, 5000)
    : null;
const sentinelTimer =
  opts.watchMode !== "local"
    ? setInterval(() => {
        sentinelMonitor.scanOnce().catch((err) => {
          logger.warn("sentinel", "Sentinel scan tick failed", { err });
        });
      }, Math.max(1000, opts.sentinelPollMs))
    : null;

scanQueue();
if (opts.watchMode !== "vm") {
  connectorManager.checkProactiveBounce().catch((err) => {
    logger.warn("connector", "Initial proactive bounce check failed", { err });
  });
}
if (opts.watchMode !== "local") {
  sentinelMonitor.scanOnce().catch((err) => {
    logger.warn("sentinel", "Initial sentinel scan failed", { err });
  });
}

function shutdown(exitCode = 0) {
  clearInterval(queueTimer);
  if (connectorTimer) clearInterval(connectorTimer);
  if (sentinelTimer) clearInterval(sentinelTimer);
  releaseInstanceLock(lockPath);
  logger.info("watcher", "Stopped", { exitCode });
  process.exit(exitCode);
}

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(0));
