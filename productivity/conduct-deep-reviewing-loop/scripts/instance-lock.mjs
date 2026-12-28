// OS-kernel IPC single-instance lock for refill-watcher.
// Uses a Windows Named Pipe (\\.\pipe\...) on win32 and a short-path Unix domain
// socket in os.tmpdir() on POSIX so abrupt termination (console X-close, SIGKILL,
// taskkill /F, reboot) cannot leave stale PID lockfiles vulnerable to PID reuse.

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const MAX_PROBE_BYTES = 4096;

export function normalizeLockDir(dirPath, platform = process.platform) {
  let resolved = path.resolve(dirPath);
  if (platform === "win32") {
    resolved = resolved.toLowerCase();
    // Strip trailing backslashes unless it is a drive root (e.g. "d:\")
    while (resolved.length > 3 && (resolved.endsWith("\\") || resolved.endsWith("/"))) {
      resolved = resolved.slice(0, -1);
    }
  } else {
    while (resolved.length > 1 && resolved.endsWith("/")) {
      resolved = resolved.slice(0, -1);
    }
  }
  return resolved;
}

export function getLockEndpoint(dirPath, { platform = process.platform, tmpDir } = {}) {
  const canonical = normalizeLockDir(dirPath, platform);
  const hash = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 24);
  if (platform === "win32") {
    return `\\\\.\\pipe\\gemini-refill-watcher-${hash}`;
  }
  const baseTmp = tmpDir ?? os.tmpdir();
  return path.join(baseTmp, `gemini-refill-watcher-${hash}.sock`);
}

function tryParseHolder(raw) {
  const line = raw.split(/\r?\n/, 1)[0]?.trim();
  if (!line) return null;
  try {
    const parsed = JSON.parse(line);
    if (Number.isInteger(parsed?.pid) && parsed.pid > 0) {
      return {
        pid: parsed.pid,
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : null,
        dir: typeof parsed.dir === "string" ? parsed.dir : null,
      };
    }
  } catch {
    // Ignore malformed payload.
  }
  return null;
}

export function probeLockHolder(endpoint, { timeoutMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    let raw = "";
    const socket = net.createConnection(endpoint);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        status: "alive",
        holder: tryParseHolder(raw),
      });
    }, timeoutMs);
    timer.unref?.();

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      connected = true;
    });
    socket.on("data", (chunk) => {
      if (raw.length < MAX_PROBE_BYTES) {
        raw += chunk.slice(0, MAX_PROBE_BYTES - raw.length);
      }
      if (raw.includes("\n")) {
        finish({ status: "alive", holder: tryParseHolder(raw) });
      }
    });
    socket.on("end", () => {
      finish({ status: "alive", holder: tryParseHolder(raw) });
    });
    socket.on("error", (err) => {
      const code = err?.code ?? "UNKNOWN";
      if (!connected && (code === "ENOENT" || code === "ECONNREFUSED")) {
        finish({ status: "stale", holder: null, code });
        return;
      }
      // EACCES / EPERM or post-connect reset means an active holder exists.
      finish({ status: "alive", holder: tryParseHolder(raw), code });
    });
  });
}

function listenOnce(endpoint, payloadLine) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.end(payloadLine);
    });

    const onError = (err) => {
      server.removeListener("listening", onListening);
      try {
        server.close();
      } catch {
        // Ignore close errors on failed bind.
      }
      reject(err);
    };

    const onListening = () => {
      server.removeListener("error", onError);
      resolve(server);
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ path: endpoint, exclusive: true });
  });
}

function cleanupLegacyLockFile(dirPath, logger) {
  const legacyLockPath = path.join(dirPath, ".watcher.lock");
  try {
    if (fs.existsSync(legacyLockPath)) {
      fs.unlinkSync(legacyLockPath);
      logger?.info?.("lock", "Removed legacy .watcher.lock file", { legacyLockPath });
    }
  } catch {
    // Best-effort cleanup only.
  }
}

export async function acquireInstanceLock(
  dirPath,
  {
    logger = null,
    platform = process.platform,
    tmpDir,
    endpoint: overrideEndpoint,
    maxAttempts = 4,
    probeTimeoutMs = 1000,
    retryDelayMs = 50,
  } = {}
) {
  const canonicalDir = normalizeLockDir(dirPath, platform);
  const endpoint = overrideEndpoint ?? getLockEndpoint(dirPath, { platform, tmpDir });
  const startedAt = new Date().toISOString();
  const payloadLine = `${JSON.stringify({ pid: process.pid, startedAt, dir: canonicalDir })}\n`;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const server = await listenOnce(endpoint, payloadLine);
      server.on("error", (err) => {
        logger?.warn?.("lock", "Instance lock server error", { endpoint, err });
      });
      server.unref();
      cleanupLegacyLockFile(dirPath, logger);

      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          server.close();
        } catch {
          // Ignore close error on teardown.
        }
        if (platform !== "win32") {
          try {
            fs.unlinkSync(endpoint);
          } catch {
            // Ignore missing or concurrently replaced socket.
          }
        }
      };

      return {
        ok: true,
        endpoint,
        pid: process.pid,
        startedAt,
        release,
      };
    } catch (err) {
      if (err?.code !== "EADDRINUSE" && err?.code !== "EACCES") {
        throw err;
      }

      const probe = await probeLockHolder(endpoint, { timeoutMs: probeTimeoutMs });
      if (probe.status === "alive") {
        return {
          ok: false,
          endpoint,
          pid: probe.holder?.pid ?? null,
          startedAt: probe.holder?.startedAt ?? null,
          reason: err.code,
        };
      }

      if (platform !== "win32") {
        try {
          fs.unlinkSync(endpoint);
          logger?.info?.("lock", "Removed stale lock socket", { endpoint });
        } catch {
          // Another process removed or replaced it; retry.
        }
      } else if (retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }
  }

  return {
    ok: false,
    endpoint,
    pid: null,
    startedAt: null,
    reason: "retry_exhausted",
  };
}
