// Manages GeminiConnector.exe lifecycle:
// 1. Coalesced on-demand restart requests (`action: "restart_connector"` in queue).
// 2. Periodic proactive bounce (default 30m):
//    - Prefers silent restart when gemini.log reports `conversations: 0` (no messages sent).
//    - If active turns exceed idle grace period, warns busy registered sessions,
//      restarts GeminiConnector.exe once, waits settleMs (default 60s), and wakes them up.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isTabBusy, log, sendMessageToTab, sleep } from "./cdp-client.mjs";

const execFileAsync = promisify(execFile);

export const RESTART_WARNING_MESSAGE =
  "System: Connection with the user's machine is Restarting and might be unavailable for ~60s, another message will be sent 60s after this message to wake you up if you need to pause waiting for the user's machine. Keep working if you don't need to wait for it.";

export const RESTART_WAKE_MESSAGE =
  "System: This message is to wake you up. You can skip this if you're already working.";

export const CONNECTOR_PROCESS_NAME = "GeminiConnector.exe";

async function getConnectorProcess() {
  try {
    const psCmd =
      "$all = @(Get-CimInstance Win32_Process -Filter \"Name='GeminiConnector.exe'\"); $pids = @($all | ForEach-Object { $_.ProcessId }); $main = $all | Where-Object { $pids -notcontains $_.ParentProcessId -and $_.CommandLine -notmatch '--file_worker' } | Sort-Object CreationDate | Select-Object -First 1 ProcessId, @{Name='CreatedMs';Expression={[DateTimeOffset]$_.CreationDate | ForEach-Object {$_.ToUnixTimeMilliseconds()}}}; if ($main) { $main | ConvertTo-Json -Compress }";
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-Command", psCmd],
      { timeout: 10000 }
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const data = JSON.parse(trimmed);
    if (!data || typeof data.ProcessId !== "number") return null;
    return { pid: data.ProcessId, createdMs: Number(data.CreatedMs) || Date.now() };
  } catch (err) {
    log(`WARN failed to query ${CONNECTOR_PROCESS_NAME}: ${err.message}`);
    return null;
  }
}

async function killConnectorProcess() {
  try {
    await execFileAsync("taskkill.exe", ["/F", "/IM", CONNECTOR_PROCESS_NAME], {
      timeout: 10000,
    });
    return true;
  } catch (err) {
    // Process may already be absent; respawn poll will confirm.
    log(`WARN taskkill ${CONNECTOR_PROCESS_NAME}: ${err.message}`);
    return false;
  }
}

function readActiveConversationsCount(logPath) {
  try {
    const stat = fs.statSync(logPath);
    const readBytes = Math.min(stat.size, 65536);
    const fd = fs.openSync(logPath, "r");
    const buf = Buffer.alloc(readBytes);
    try {
      fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.toString("utf8");
    const re = /Updated active client-tool session set; conversations:\s*(\d+)/g;
    let match;
    let last = null;
    while ((match = re.exec(text)) !== null) {
      last = Number(match[1]);
    }
    return last;
  } catch {
    return null;
  }
}

function loadRegisteredSessions(sessionsDir) {
  if (!fs.existsSync(sessionsDir)) return [];
  const sessions = [];
  for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) {
      continue;
    }
    try {
      const data = JSON.parse(
        fs.readFileSync(path.join(sessionsDir, entry.name), "utf8")
      );
      if (data && typeof data.convoId === "string" && data.convoId.trim()) {
        sessions.push({
          convoId: data.convoId.trim(),
          url:
            typeof data.url === "string" && data.url.trim().startsWith("http")
              ? data.url.trim()
              : undefined,
        });
      }
    } catch (err) {
      log(`WARN skipping invalid session file ${entry.name}: ${err.message}`);
    }
  }
  return sessions;
}

export function createConnectorManager({ opts, sessionsDir, moveToFailed }) {
  fs.mkdirSync(sessionsDir, { recursive: true });

  let restartPromise = null;
  let lastRestartAt = 0;
  let ageExceededSince = null;
  const seenRestartNonces = new Map(); // convoId -> Set<nonce>
  const pendingWaiters = []; // on-demand restart_connector requests waiting for completion

  function hasSeenNonce(convoId, nonce) {
    return seenRestartNonces.get(convoId)?.has(nonce) || false;
  }

  function markNonceSeen(convoId, nonce) {
    let set = seenRestartNonces.get(convoId);
    if (!set) {
      set = new Set();
      seenRestartNonces.set(convoId, set);
    }
    set.add(nonce);
  }

  async function waitForNewConnectorPid(oldPid, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const proc = await getConnectorProcess();
      if (proc && proc.pid !== oldPid) {
        return proc;
      }
      await sleep(1000);
    }
    return null;
  }

  async function bounceConnectorBinary(reason, settleMs) {
    const before = await getConnectorProcess();
    const oldPid = before?.pid ?? null;
    log(`CONNECTOR RESTART (${reason}) oldPid=${oldPid ?? "none"}`);
    await killConnectorProcess();

    const respawned = await waitForNewConnectorPid(oldPid, 30000);
    if (respawned) {
      log(`CONNECTOR RESPAWNED newPid=${respawned.pid}; settling ${settleMs}ms`);
    } else {
      log(`WARN no new ${CONNECTOR_PROCESS_NAME} PID observed within 30s; settling ${settleMs}ms`);
    }
    await sleep(settleMs);
    lastRestartAt = Date.now();
    ageExceededSince = null;
  }

  async function notifySessions(targets, message, { createIfMissing, waitForIdle }) {
    await Promise.allSettled(
      targets.map(async (s) => {
        try {
          await sendMessageToTab(s.convoId, message, {
            port: opts.port,
            targetUrlOverride: s.url,
            createIfMissing,
            waitForIdle,
            waitTimeoutMs: opts.waitTimeoutMs,
            idleDebounceMs: opts.idleDebounceMs,
            pollMs: opts.pollMs,
          });
          log(`CONNECTOR NOTIFY OK -> ${s.convoId}`);
        } catch (err) {
          log(`WARN CONNECTOR NOTIFY failed -> ${s.convoId}: ${err.message}`);
        }
      })
    );
  }

  async function executeRestartCycle({ reason, notifyBusySessions }) {
    const warned = [];
    if (notifyBusySessions) {
      const registered = loadRegisteredSessions(sessionsDir);
      const checks = await Promise.allSettled(
        registered.map(async (s) => {
          const status = await isTabBusy(s.convoId, opts.port, {
            createIfMissing: true,
            targetUrlOverride: s.url,
          });
          return { ...s, ...status };
        })
      );
      for (const c of checks) {
        if (c.status === "fulfilled" && c.value.open && c.value.busy) {
          warned.push(c.value);
        }
      }
      if (warned.length > 0) {
        log(`CONNECTOR WARNING ${warned.length} busy registered session(s)`);
        await notifySessions(warned, RESTART_WARNING_MESSAGE, {
          createIfMissing: false,
          waitForIdle: false,
        });
        await sleep(10000);
      }
    }

    await bounceConnectorBinary(reason, opts.connectorSettleMs);

    if (warned.length > 0) {
      log(`CONNECTOR WAKE-UP ${warned.length} previously warned session(s)`);
      await notifySessions(warned, RESTART_WAKE_MESSAGE, {
        createIfMissing: false,
        waitForIdle: false,
      });
    }

    // Deliver replies to every queued on-demand `restart_connector` waiter.
    while (pendingWaiters.length > 0) {
      const batch = pendingWaiters.splice(0, pendingWaiters.length);
      await Promise.allSettled(
        batch.map(async (w) => {
          try {
            const msg = w.message || RESTART_WAKE_MESSAGE;
            await sendMessageToTab(w.convoId, msg, {
              port: opts.port,
              targetUrlOverride: w.url,
              createIfMissing: true,
              waitForIdle: true,
              waitTimeoutMs: opts.waitTimeoutMs,
              idleDebounceMs: opts.idleDebounceMs,
              pollMs: opts.pollMs,
            });
            markNonceSeen(w.convoId, w.nonce);
            if (fs.existsSync(w.filePath)) fs.unlinkSync(w.filePath);
            log(`OK restart_connector reply -> ${w.convoId} (${path.basename(w.filePath)})`);
          } catch (err) {
            moveToFailed(w.filePath, `restart_connector reply failed: ${err.message}`);
          }
        })
      );
    }
  }

  function startOrJoinRestart(options) {
    if (!restartPromise) {
      restartPromise = executeRestartCycle(options).finally(() => {
        restartPromise = null;
      });
    }
    return restartPromise;
  }

  function enqueueRestartRequest(filePath, payload) {
    const { convoId, nonce } = payload;
    const base = path.basename(filePath);
    if (hasSeenNonce(convoId, nonce)) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      log(`SKIP duplicate restart_connector nonce ${nonce} for ${convoId} (${base})`);
      return Promise.resolve();
    }

    const waiter = {
      filePath,
      convoId,
      nonce,
      url:
        typeof payload.url === "string" && payload.url.trim().startsWith("http")
          ? payload.url.trim()
          : undefined,
      message:
        typeof payload.message === "string" && payload.message.trim().length > 0
          ? payload.message.trim()
          : undefined,
    };

    // Cooldown: if connector was restarted very recently, skip killing again and just notify.
    const withinCooldown =
      lastRestartAt > 0 && Date.now() - lastRestartAt < opts.connectorCooldownMs;
    if (withinCooldown && !restartPromise) {
      log(`CONNECTOR COOLDOWN skip kill for ${convoId} (${base}); sending wake message`);
      return sendMessageToTab(waiter.convoId, waiter.message || RESTART_WAKE_MESSAGE, {
        port: opts.port,
        targetUrlOverride: waiter.url,
        createIfMissing: true,
        waitForIdle: true,
        waitTimeoutMs: opts.waitTimeoutMs,
        idleDebounceMs: opts.idleDebounceMs,
        pollMs: opts.pollMs,
      })
        .then(() => {
          markNonceSeen(waiter.convoId, waiter.nonce);
          if (fs.existsSync(waiter.filePath)) fs.unlinkSync(waiter.filePath);
        })
        .catch((err) =>
          moveToFailed(waiter.filePath, `restart_connector cooldown reply failed: ${err.message}`)
        );
    }

    pendingWaiters.push(waiter);
    log(`QUEUED restart_connector from ${convoId} (${base}); waiters=${pendingWaiters.length}`);
    return startOrJoinRestart({
      reason: `on-demand request from ${convoId}`,
      notifyBusySessions: false,
    });
  }

  let checkingAge = false;
  async function checkProactiveBounce() {
    if (opts.connectorMaxAgeMin <= 0 || restartPromise || checkingAge) return;
    checkingAge = true;
    try {
      const proc = await getConnectorProcess();
      if (!proc) return;
      const ageMs = Date.now() - proc.createdMs;
      const maxAgeMs = opts.connectorMaxAgeMin * 60 * 1000;
      if (ageMs < maxAgeMs) {
        if (ageExceededSince !== null) {
          log(
            `CONNECTOR AGE reset (pid=${proc.pid}, age=${Math.round(ageMs / 60000)}m)`
          );
          ageExceededSince = null;
        }
        return;
      }

      const activeCount = readActiveConversationsCount(opts.geminiLogPath);
      if (activeCount === 0) {
        log(
          `CONNECTOR AGE ${Math.round(ageMs / 60000)}m >= ${opts.connectorMaxAgeMin}m and idle (conversations=0); bouncing silently`
        );
        await startOrJoinRestart({
          reason: `proactive idle bounce (${Math.round(ageMs / 60000)}m)`,
          notifyBusySessions: false,
        });
        return;
      }

      if (ageExceededSince === null) {
        ageExceededSince = Date.now();
        log(
          `CONNECTOR AGE ${Math.round(ageMs / 60000)}m reached; active conversations=${activeCount ?? "unknown"}, waiting up to ${Math.round(opts.connectorIdleGraceMs / 1000)}s for idle`
        );
      }
      if (Date.now() - ageExceededSince >= opts.connectorIdleGraceMs) {
        log(
          `CONNECTOR IDLE GRACE exceeded (conversations=${activeCount ?? "unknown"}); warning busy sessions and bouncing`
        );
        await startOrJoinRestart({
          reason: `proactive forced bounce (${Math.round(ageMs / 60000)}m)`,
          notifyBusySessions: true,
        });
      }
    } finally {
      checkingAge = false;
    }
  }

  return { enqueueRestartRequest, checkProactiveBounce };
}
