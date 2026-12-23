// Manages Gemini Desktop / GeminiConnector.exe lifecycle with guaranteed wake delivery:
// 1. Supports `--restart-mode <app|connector>` (default: `connector`):
//    - `app`: kills Gemini.exe process tree and relaunches via Squirrel stub (`%LOCALAPPDATA%\Google\Gemini\Gemini.exe`),
//      resetting both Electron webview stream state and GeminiConnector.exe. Tracks Gemini.exe age for proactive bounce.
//    - `connector`: kills only GeminiConnector.exe and lets Gemini.exe respawn it. Tracks GeminiConnector.exe age.
// 2. Unified restart pipeline for ALL triggers:
//    - Proactive bounce when target age >= connectorMaxAgeMin
//      (uses gemini.log `conversations: 0` sustained >= connectorIdleDebounceMs ONLY for kill timing)
//    - Coalesced on-demand `restart_connector` requests
//    - External connector PID changes (manual End task or crash/respawn outside watcher)
// 3. Asymmetric pre-kill / post-settle notifications:
//    - Pre-kill WARNING goes ONLY to open & busy registered sessions (never wakes idle tabs into kill).
//    - Post-settle WAKE goes to ALL currently registered sessions (plus merged on-demand waiters),
//      verified against input-box clearing, with durable disk-backed pendingWake retry queue.
// 4. Health check confirms BOTH new main sidecar PID AND fresh `pipe_connected` log event before settling.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isTabBusy, sendMessageToTab, sleep } from "./cdp-client.mjs";
import { createConnectorStateStore } from "./connector-state.mjs";
import { defaultLogger } from "./logger.mjs";

const execFileAsync = promisify(execFile);

export const RESTART_WARNING_MESSAGE =
  "System: Connection with the user's machine is Restarting and might be unavailable for ~60s, another message will be sent 60s after this message to wake you up if you need to pause waiting for the user's machine. Keep working if you don't need to wait for it.";

export const RESTART_WAKE_MESSAGE =
  "System: Connection with the user's machine restarted and settled (~60s). This message is to wake you up; you can skip this if you're already working.";

export const CONNECTOR_PROCESS_NAME = "GeminiConnector.exe";
export const GEMINI_APP_PROCESS_NAME = "Gemini.exe";
export const DEFAULT_RESTART_MODE = "connector";

const RETRY_BACKOFF_MS = [5000, 15000, 30000, 60000];
const DEFAULT_IDLE_DEBOUNCE_MS = 30000;
const DEFAULT_CONNECTOR_HEALTH_TIMEOUT_MS = 30000;
const DEFAULT_APP_HEALTH_TIMEOUT_MS = 45000;
const DEFAULT_APP_RELAUNCH_DELAY_MS = 1500;
const DEFAULT_IDLE_WAKE_WARN_THRESHOLD = 4;
const DEFAULT_MAX_UNACKED_WAKES = 5;

export function normalizeRestartMode(raw) {
  const mode = String(raw ?? DEFAULT_RESTART_MODE).trim().toLowerCase();
  if (mode !== "app" && mode !== "connector") {
    throw new Error(`Invalid restart mode "${raw}". Expected one of: app, connector.`);
  }
  return mode;
}

export function defaultGeminiAppPath() {
  return path.join(process.env.LOCALAPPDATA || "", "Google", "Gemini", GEMINI_APP_PROCESS_NAME);
}

async function defaultGetGeminiAppProcess(logger) {
  try {
    const psCmd =
      "$main = Get-CimInstance Win32_Process -Filter \"Name='Gemini.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Sort-Object CreationDate | Select-Object -First 1 ProcessId, @{Name='CreatedMs';Expression={[DateTimeOffset]$_.CreationDate | ForEach-Object {$_.ToUnixTimeMilliseconds()}}}; if ($main) { $main | ConvertTo-Json -Compress }";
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
    logger.warn("connector", "Failed querying Gemini.exe main process", { err });
    return null;
  }
}

async function defaultGetConnectorProcess(logger) {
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
    logger.warn("connector", "Failed querying connector process", { err });
    return null;
  }
}

async function defaultKillConnectorProcess(logger) {
  try {
    await execFileAsync("taskkill.exe", ["/F", "/IM", CONNECTOR_PROCESS_NAME], {
      timeout: 10000,
    });
    return true;
  } catch (err) {
    // Process may already be absent; health poll will confirm respawn.
    logger.warn("connector", "taskkill exited non-zero (may already be gone)", { err });
    return false;
  }
}

async function defaultRestartGeminiApp(logger, launcherPath, waitFn) {
  try {
    await execFileAsync("taskkill.exe", ["/F", "/IM", GEMINI_APP_PROCESS_NAME, "/T"], {
      timeout: 15000,
    });
  } catch (err) {
    logger.warn("connector", "taskkill Gemini.exe tree exited non-zero (may already be closed)", {
      err,
    });
  }

  await waitFn(DEFAULT_APP_RELAUNCH_DELAY_MS);

  if (!fs.existsSync(launcherPath)) {
    throw new Error(`Gemini launcher not found: ${launcherPath}`);
  }
  const child = spawn(launcherPath, [], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.unref();
  logger.info("connector", "Relaunched Gemini desktop app", {
    launcherPath,
    launcherPid: child.pid ?? null,
  });
  return true;
}

function readLogTail(logPath, maxBytes = 65536) {
  try {
    const stat = fs.statSync(logPath);
    const readBytes = Math.min(stat.size, maxBytes);
    const fd = fs.openSync(logPath, "r");
    const buf = Buffer.alloc(readBytes);
    try {
      fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

function defaultReadActiveConversationsCount(logPath) {
  const text = readLogTail(logPath);
  if (text === null) return null;
  const re = /Updated active client-tool session set; conversations:\s*(\d+)/g;
  let match;
  let last = null;
  while ((match = re.exec(text)) !== null) {
    last = Number(match[1]);
  }
  return last;
}

function defaultReadLastPipeConnectedTimestamp(logPath) {
  const text = readLogTail(logPath);
  if (text === null) return { readable: false, ts: null };
  const re = /^\[([^\]]+)\].*Incremented connector_lifecycle_count:\s*pipe_connected/gm;
  let match;
  let last = null;
  while ((match = re.exec(text)) !== null) {
    last = match[1];
  }
  return { readable: true, ts: last };
}

function defaultUrlForConvo(convoId) {
  return `https://gemini.google.com/u/0/app/${encodeURIComponent(convoId)}`;
}

function loadRegisteredSessions(sessionsDir, logger) {
  if (!fs.existsSync(sessionsDir)) return [];
  const sessions = [];
  for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) {
      continue;
    }
    const fullPath = path.join(sessionsDir, entry.name);
    let raw = "";
    let ageMs = 0;
    try {
      raw = fs.readFileSync(fullPath, "utf8");
      ageMs = Date.now() - fs.statSync(fullPath).mtimeMs;
    } catch (err) {
      logger.warn("sessions", "Failed reading session file", {
        file: entry.name,
        err,
      });
      continue;
    }
    if (!raw.trim() && ageMs < 2000) {
      logger.debug("sessions", "Skipping newly created empty session file", {
        file: entry.name,
      });
      continue;
    }
    try {
      const data = JSON.parse(raw);
      if (data && typeof data.convoId === "string" && data.convoId.trim()) {
        const convoId = data.convoId.trim();
        sessions.push({
          convoId,
          url:
            typeof data.url === "string" && data.url.trim().startsWith("http")
              ? data.url.trim()
              : defaultUrlForConvo(convoId),
          lastAckAt:
            typeof data.lastAckAt === "string" && data.lastAckAt.trim()
              ? data.lastAckAt.trim()
              : null,
        });
      } else {
        logger.warn("sessions", "Skipping session file missing convoId", {
          file: entry.name,
        });
      }
    } catch (err) {
      if (ageMs < 2000) {
        logger.debug("sessions", "Skipping partially written session file", {
          file: entry.name,
        });
        continue;
      }
      logger.warn("sessions", "Skipping invalid session JSON file", {
        file: entry.name,
        err,
      });
    }
  }
  return sessions;
}

function getRetryDelayMs(attempts) {
  const idx = Math.min(Math.max(attempts - 1, 0), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[idx];
}

export function createConnectorManager({
  opts,
  sessionsDir,
  statePath,
  moveToFailed,
  logger = defaultLogger,
  deps = {},
}) {
  fs.mkdirSync(sessionsDir, { recursive: true });

  const restartMode = normalizeRestartMode(opts.restartMode);
  const geminiAppPath = opts.geminiAppPath || defaultGeminiAppPath();

  const wait = deps.sleep || sleep;
  const getConnectorProcess =
    deps.getConnectorProcess || (() => defaultGetConnectorProcess(logger));
  const getGeminiAppProcess =
    deps.getGeminiAppProcess || (() => defaultGetGeminiAppProcess(logger));
  const killConnectorProcess =
    deps.killConnectorProcess || (() => defaultKillConnectorProcess(logger));
  const restartGeminiApp =
    deps.restartGeminiApp ||
    (() => defaultRestartGeminiApp(logger, geminiAppPath, wait));
  const readActiveConversationsCount =
    deps.readActiveConversationsCount || defaultReadActiveConversationsCount;
  const readLastPipeConnectedTimestamp =
    deps.readLastPipeConnectedTimestamp || defaultReadLastPipeConnectedTimestamp;
  const checkTabBusy = deps.isTabBusy || isTabBusy;
  const sendToTab = deps.sendMessageToTab || sendMessageToTab;
  const nowMono = deps.nowMono || (() => performance.now());

  const idleDebounceMs = opts.connectorIdleDebounceMs ?? DEFAULT_IDLE_DEBOUNCE_MS;
  const defaultHealthTimeout =
    restartMode === "app"
      ? DEFAULT_APP_HEALTH_TIMEOUT_MS
      : DEFAULT_CONNECTOR_HEALTH_TIMEOUT_MS;
  const healthTimeoutMs = opts.connectorHealthTimeoutMs ?? defaultHealthTimeout;
  const preKillWarnWaitMs = opts.connectorPreKillWarnWaitMs ?? 10000;
  const idleWakeWarnThreshold =
    opts.idleWakeWarnThreshold ?? DEFAULT_IDLE_WAKE_WARN_THRESHOLD;
  const maxUnackedWakes = opts.maxUnackedWakes ?? DEFAULT_MAX_UNACKED_WAKES;

  const resolvedStatePath =
    statePath || path.join(path.dirname(sessionsDir), ".connector-state.json");
  const stateStore = createConnectorStateStore(resolvedStatePath, logger);

  let phase = "idle";
  let bounceSeq = 0;
  let restartPromise = null;
  let draining = false;
  let checkingAge = false;
  let lastRestartMono = 0;
  let ageExceededSinceMono = null;
  let idleZeroSinceMono = null;
  let connectorHealthy = true;

  const seenRestartNonces = new Map(); // convoId -> Set<nonce>
  const pendingOnDemand = []; // waiting on-demand restart_connector payloads
  const nextAttemptMonoByConvo = new Map(); // convoId -> monotonic ms

  function setPhase(nextPhase, fields = {}) {
    if (phase === nextPhase) return;
    const prev = phase;
    phase = nextPhase;
    logger.state("connector", prev, nextPhase, fields);
  }

  function nextBounceId() {
    bounceSeq += 1;
    return `b-${Date.now()}-${bounceSeq}`;
  }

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

  function syncAckFromSession(session) {
    if (maxUnackedWakes <= 0) return;
    if (!session.lastAckAt) return;
    const current = stateStore.getWakeBudget(session.convoId);
    if (current?.lastSeenAck === session.lastAckAt) return;
    const wasModified =
      current && (current.remaining < maxUnackedWakes || current.paused);
    stateStore.setWakeBudget(session.convoId, {
      remaining: maxUnackedWakes,
      lastSeenAck: session.lastAckAt,
      paused: false,
      lastWakeAtUtc: current?.lastWakeAtUtc ?? null,
    });
    stateStore.setConsecutiveIdleWakes(session.convoId, 0);
    if (wasModified) {
      logger.info("connector", "WAKE_BUDGET_RESET", {
        convoId: session.convoId,
        reason: "session_ack",
        remaining: maxUnackedWakes,
        lastAckAt: session.lastAckAt,
      });
    }
  }

  function isWakePaused(convoId) {
    if (maxUnackedWakes <= 0) return false;
    return stateStore.getWakeBudget(convoId)?.paused === true;
  }

  function recordLocalActivity(convoId, reason = "local_request") {
    if (maxUnackedWakes <= 0) return;
    const current = stateStore.getWakeBudget(convoId);
    const shouldLog =
      !current || current.remaining < maxUnackedWakes || current.paused;
    stateStore.setWakeBudget(convoId, {
      remaining: maxUnackedWakes,
      lastSeenAck: current?.lastSeenAck ?? null,
      paused: false,
      lastWakeAtUtc: current?.lastWakeAtUtc ?? null,
    });
    stateStore.setConsecutiveIdleWakes(convoId, 0);
    stateStore.save();
    if (shouldLog) {
      logger.info("connector", "WAKE_BUDGET_RESET", {
        convoId,
        reason,
        remaining: maxUnackedWakes,
      });
    }
  }

  function consumeWakeBudget(convoId) {
    if (maxUnackedWakes <= 0) return;
    const current = stateStore.getWakeBudget(convoId);
    const prevRemaining =
      Number.isInteger(current?.remaining) && current.remaining >= 0
        ? current.remaining
        : maxUnackedWakes;
    const nextRemaining = Math.max(0, prevRemaining - 1);
    const paused = nextRemaining <= 0;
    stateStore.setWakeBudget(convoId, {
      remaining: nextRemaining,
      lastSeenAck: current?.lastSeenAck ?? null,
      paused,
      lastWakeAtUtc: new Date().toISOString(),
    });
    if (paused) {
      logger.error("connector", "WAKE_BUDGET_EXHAUSTED", {
        convoId,
        remaining: 0,
        maxUnackedWakes,
        action: "paused; awaiting manual fix, lastAckAt update, or new local request",
      });
    } else {
      logger.info("connector", "WAKE_BUDGET_DECREMENT", {
        convoId,
        remaining: nextRemaining,
        maxUnackedWakes,
      });
    }
  }

  // Rehydrate monotonic retry timers for entries persisted before a watcher restart.
  const recovered = stateStore.getPendingEntries();
  if (recovered.length > 0) {
    const nowWall = Date.now();
    for (const entry of recovered) {
      const targetWall = entry.nextAttemptAtUtc
        ? Date.parse(entry.nextAttemptAtUtc)
        : nowWall;
      const delayMs = Number.isFinite(targetWall) ? Math.max(0, targetWall - nowWall) : 0;
      nextAttemptMonoByConvo.set(entry.convoId, nowMono() + delayMs);
    }
    logger.state("connector", "boot", "recovered_pending", {
      count: recovered.length,
      convoIds: recovered.map((e) => e.convoId).join(","),
    });
  }

  function upsertPendingEntry({
    convoId,
    url,
    reason,
    bounceId,
    wasWarned = false,
    wasBusyBeforeKill = null,
    lastError = null,
    customMessage = null,
    onDemandNonce = null,
    onDemandFile = null,
  }) {
    const existing = stateStore.getState().pendingWake[convoId];
    const nowUtc = new Date().toISOString();
    const entry = {
      convoId,
      url: url || existing?.url || defaultUrlForConvo(convoId),
      reason: reason || existing?.reason || "connector_restart",
      bounceId: bounceId || existing?.bounceId || null,
      wasWarned: Boolean(wasWarned || existing?.wasWarned),
      wasBusyBeforeKill:
        wasBusyBeforeKill !== null
          ? wasBusyBeforeKill
          : existing?.wasBusyBeforeKill ?? null,
      attempts: existing?.attempts ?? 0,
      nextAttemptAtUtc: nowUtc,
      lastError: lastError ?? existing?.lastError ?? null,
      enqueuedAtUtc: existing?.enqueuedAtUtc || nowUtc,
      customMessage: customMessage || existing?.customMessage || null,
      onDemandNonce: onDemandNonce || existing?.onDemandNonce || null,
      onDemandFile: onDemandFile || existing?.onDemandFile || null,
    };
    stateStore.upsertPending(entry);
    nextAttemptMonoByConvo.set(convoId, nowMono());
    return entry;
  }

  async function waitForHealthyConnector(oldPid, pipeMarkerBefore, timeoutMs) {
    const startMono = nowMono();
    let seenPid = null;
    while (nowMono() - startMono < timeoutMs) {
      const proc = await getConnectorProcess();
      if (proc && proc.pid !== oldPid) {
        seenPid = proc;
        const pipeInfo = readLastPipeConnectedTimestamp(opts.geminiLogPath);
        if (!pipeInfo.readable) {
          logger.warn(
            "connector",
            "gemini.log unreadable; accepting respawned PID without pipe_connected check",
            { newPid: proc.pid }
          );
          return { ok: true, proc, pipeVerified: false, pipeTs: null };
        }
        if (pipeInfo.ts && pipeInfo.ts !== pipeMarkerBefore.ts) {
          return { ok: true, proc, pipeVerified: true, pipeTs: pipeInfo.ts };
        }
      }
      await wait(1000);
    }
    return { ok: false, proc: seenPid, pipeVerified: false, pipeTs: null };
  }

  function mergeSessionsAndWaitersIntoPending(bounceId, reason) {
    const registered = loadRegisteredSessions(sessionsDir, logger);
    const registeredById = new Map(registered.map((s) => [s.convoId, s]));

    // Remove entries whose session explicitly deregistered during settle (unless on-demand waiter).
    for (const existing of stateStore.getPendingEntries()) {
      if (!existing.onDemandFile && !registeredById.has(existing.convoId)) {
        logger.info("connector", "SKIP deregistered session before post-settle notify", {
          convoId: existing.convoId,
          bounceId,
        });
        stateStore.removePending(existing.convoId);
        stateStore.deleteWakeBudget(existing.convoId);
        nextAttemptMonoByConvo.delete(existing.convoId);
      }
    }

    // Also prune wakeBudget entries for sessions no longer registered on disk.
    for (const convoId of Object.keys(stateStore.getState().wakeBudget || {})) {
      if (!registeredById.has(convoId)) {
        stateStore.deleteWakeBudget(convoId);
      }
    }

    // Sync agent ack timestamps, then enqueue every non-paused registered session.
    for (const s of registered) {
      syncAckFromSession(s);
      if (isWakePaused(s.convoId)) {
        logger.info("connector", "SKIP paused session (wake budget exhausted)", {
          convoId: s.convoId,
          bounceId,
        });
        stateStore.removePending(s.convoId);
        nextAttemptMonoByConvo.delete(s.convoId);
        continue;
      }
      upsertPendingEntry({
        convoId: s.convoId,
        url: s.url,
        reason,
        bounceId,
      });
    }

    // Merge coalesced on-demand restart_connector waiters (1 message per convoId).
    if (pendingOnDemand.length > 0) {
      const batch = pendingOnDemand.splice(0, pendingOnDemand.length);
      for (const w of batch) {
        upsertPendingEntry({
          convoId: w.convoId,
          url: w.url,
          reason: "on_demand_restart_connector",
          bounceId,
          customMessage: w.message || RESTART_WAKE_MESSAGE,
          onDemandNonce: w.nonce,
          onDemandFile: w.filePath,
        });
      }
    }

    stateStore.save();
  }

  async function drainPendingWakes({ forceDue = false } = {}) {
    if (draining || !connectorHealthy) return;
    if (
      phase !== "idle" &&
      phase !== "age_grace" &&
      phase !== "idle_debounce" &&
      phase !== "post_settle_notify"
    ) {
      return;
    }

    const entries = stateStore.getPendingEntries();
    if (entries.length === 0) return;

    const nowM = nowMono();
    const due = entries.filter((e) => {
      if (forceDue) return true;
      const targetMono = nextAttemptMonoByConvo.get(e.convoId) ?? 0;
      return nowM >= targetMono;
    });
    if (due.length === 0) return;

    draining = true;
    const registeredIds = new Set(
      loadRegisteredSessions(sessionsDir, logger).map((s) => s.convoId)
    );

    try {
      await Promise.allSettled(
        due.map(async (entry) => {
          // Respect explicit deregistration between retries (keep on-demand requests).
          if (!entry.onDemandFile && !registeredIds.has(entry.convoId)) {
            logger.info("connector", "SKIP deregistered pending wake", {
              convoId: entry.convoId,
              bounceId: entry.bounceId,
            });
            stateStore.removePending(entry.convoId);
            nextAttemptMonoByConvo.delete(entry.convoId);
            stateStore.save();
            return;
          }

          const message = entry.customMessage || RESTART_WAKE_MESSAGE;
          try {
            const res = await sendToTab(entry.convoId, message, {
              port: opts.port,
              targetUrlOverride: entry.url,
              createIfMissing: true,
              waitForIdle: false,
              waitTimeoutMs: opts.waitTimeoutMs,
              idleDebounceMs: opts.idleDebounceMs,
              pollMs: opts.pollMs,
              logger,
            });

            if (entry.onDemandNonce) {
              markNonceSeen(entry.convoId, entry.onDemandNonce);
            }
            if (entry.onDemandFile && fs.existsSync(entry.onDemandFile)) {
              fs.unlinkSync(entry.onDemandFile);
            }

            // Only generic restart wakes consume the unacked-wake budget (never on-demand replies).
            if (!entry.onDemandFile) {
              consumeWakeBudget(entry.convoId);
            }

            // Track consecutive idle wakes to warn operator about potentially stale registrations.
            if (!res.wasBusy) {
              const count = stateStore.getConsecutiveIdleWakes(entry.convoId) + 1;
              stateStore.setConsecutiveIdleWakes(entry.convoId, count);
              if (count >= idleWakeWarnThreshold) {
                logger.warn(
                  "connector",
                  "Session received consecutive idle wakes; verify it has not finished without deregistering",
                  { convoId: entry.convoId, consecutiveIdleWakes: count }
                );
              }
            } else {
              stateStore.setConsecutiveIdleWakes(entry.convoId, 0);
            }

            stateStore.removePending(entry.convoId);
            nextAttemptMonoByConvo.delete(entry.convoId);
            stateStore.save();
            logger.event("connector", "NOTIFY_OK", {
              convoId: entry.convoId,
              bounceId: entry.bounceId,
              reason: entry.reason,
              strategy: res.strategy,
              clicked: res.clicked,
              wasBusy: res.wasBusy,
              busyNow: res.busyNow,
              attempts: entry.attempts + 1,
            });
          } catch (err) {
            const nextAttempts = entry.attempts + 1;
            const backoffMs = getRetryDelayMs(nextAttempts);
            const updated = {
              ...entry,
              attempts: nextAttempts,
              lastError: err instanceof Error ? err.message : String(err),
              nextAttemptAtUtc: new Date(Date.now() + backoffMs).toISOString(),
            };
            stateStore.upsertPending(updated);
            nextAttemptMonoByConvo.set(entry.convoId, nowMono() + backoffMs);
            stateStore.save();
            logger.warn("connector", "NOTIFY_RETRY", {
              convoId: entry.convoId,
              bounceId: entry.bounceId,
              attempts: nextAttempts,
              nextRetryInMs: backoffMs,
              err,
            });
          }
        })
      );
    } finally {
      draining = false;
    }
  }

  async function executeRestartCycle({ reason, bounceId }) {
    stateStore.recordBounce(bounceId);
    ageExceededSinceMono = null;
    idleZeroSinceMono = null;

    // Phase 1: Pre-kill notify ONLY open & busy registered sessions.
    setPhase("pre_kill_notify", { bounceId, reason });
    const registered = loadRegisteredSessions(sessionsDir, logger);
    const warned = [];

    await Promise.allSettled(
      registered.map(async (s) => {
        syncAckFromSession(s);
        if (isWakePaused(s.convoId)) {
          logger.info("connector", "SKIP pre-kill warning for paused session (wake budget exhausted)", {
            convoId: s.convoId,
            bounceId,
          });
          return;
        }
        let status;
        try {
          status = await checkTabBusy(s.convoId, opts.port, {
            createIfMissing: true,
            targetUrlOverride: s.url,
            logger,
          });
        } catch (err) {
          logger.warn("connector", "Pre-kill check failed; deferring wake to post-settle", {
            convoId: s.convoId,
            bounceId,
            err,
          });
          upsertPendingEntry({
            convoId: s.convoId,
            url: s.url,
            reason,
            bounceId,
            wasWarned: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
          return;
        }

        if (status.open && status.busy) {
          try {
            const res = await sendToTab(s.convoId, RESTART_WARNING_MESSAGE, {
              port: opts.port,
              targetUrlOverride: s.url,
              createIfMissing: false,
              waitForIdle: false,
              waitTimeoutMs: opts.waitTimeoutMs,
              idleDebounceMs: opts.idleDebounceMs,
              pollMs: opts.pollMs,
              logger,
            });
            warned.push(s.convoId);
            upsertPendingEntry({
              convoId: s.convoId,
              url: s.url,
              reason,
              bounceId,
              wasWarned: true,
              wasBusyBeforeKill: true,
            });
            logger.event("connector", "PRE_KILL_WARN_OK", {
              convoId: s.convoId,
              bounceId,
              strategy: res.strategy,
              clicked: res.clicked,
            });
          } catch (err) {
            logger.warn("connector", "Pre-kill warning failed; deferring wake to post-settle", {
              convoId: s.convoId,
              bounceId,
              err,
            });
            upsertPendingEntry({
              convoId: s.convoId,
              url: s.url,
              reason,
              bounceId,
              wasWarned: false,
              wasBusyBeforeKill: true,
              lastError: err instanceof Error ? err.message : String(err),
            });
          }
        } else {
          logger.debug("connector", "Skipping pre-kill warning for idle session", {
            convoId: s.convoId,
            bounceId,
            open: status.open,
            busy: status.busy,
          });
          upsertPendingEntry({
            convoId: s.convoId,
            url: s.url,
            reason,
            bounceId,
            wasWarned: false,
            wasBusyBeforeKill: false,
          });
        }
      })
    );

    stateStore.save();

    if (warned.length > 0 && preKillWarnWaitMs > 0) {
      logger.info("connector", "Waiting grace before kill after pre-kill warnings", {
        bounceId,
        warnedCount: warned.length,
        waitMs: preKillWarnWaitMs,
      });
      await wait(preKillWarnWaitMs);
    }

    // Phase 2: Kill (& relaunch app in 'app' mode) and verify health (PID change + fresh pipe_connected).
    const beforeConnector = await getConnectorProcess();
    const oldConnectorPid = beforeConnector?.pid ?? null;
    const beforeApp = restartMode === "app" ? await getGeminiAppProcess() : null;
    const oldTargetPid =
      restartMode === "app" ? beforeApp?.pid ?? null : oldConnectorPid;
    const pipeMarkerBefore = readLastPipeConnectedTimestamp(opts.geminiLogPath);

    setPhase("killing", {
      bounceId,
      restartMode,
      oldPid: oldTargetPid ?? "none",
      oldConnectorPid: oldConnectorPid ?? "none",
      reason,
    });
    if (restartMode === "app") {
      await restartGeminiApp();
    } else {
      await killConnectorProcess();
    }

    setPhase("waiting_health", {
      bounceId,
      restartMode,
      oldConnectorPid: oldConnectorPid ?? "none",
      healthTimeoutMs,
    });
    const health = await waitForHealthyConnector(
      oldConnectorPid,
      pipeMarkerBefore,
      healthTimeoutMs
    );

    if (!health.ok) {
      connectorHealthy = false;
      stateStore.setLastConnectorPid(null);
      stateStore.save();
      logger.error(
        "connector",
        "Connector health check failed after restart; deferring post-settle notifications",
        {
          bounceId,
          restartMode,
          oldConnectorPid,
          observedNewPid: health.proc?.pid ?? null,
          pendingCount: stateStore.getPendingEntries().length,
        }
      );
      setPhase("idle", { bounceId, healthOk: false });
      return;
    }

    connectorHealthy = true;
    stateStore.setLastConnectorPid(health.proc.pid);
    stateStore.save();
    lastRestartMono = nowMono();

    setPhase("settling", {
      bounceId,
      newPid: health.proc.pid,
      pipeVerified: health.pipeVerified,
      settleMs: opts.connectorSettleMs,
    });
    await wait(opts.connectorSettleMs);

    // Phase 3: Re-snapshot sessions, merge pending + waiters, deliver with durable retry.
    setPhase("post_settle_notify", { bounceId, newPid: health.proc.pid });
    mergeSessionsAndWaitersIntoPending(bounceId, reason);
    await drainPendingWakes({ forceDue: true });
    setPhase("idle", {
      bounceId,
      remainingPending: stateStore.getPendingEntries().length,
    });
  }

  async function executeExternalRespawnCycle(oldPid, newProc) {
    const bounceId = nextBounceId();
    stateStore.recordBounce(bounceId);
    ageExceededSinceMono = null;
    idleZeroSinceMono = null;

    setPhase("external_pid_detected", { bounceId, oldPid, newPid: newProc.pid });
    const pipeInfo = readLastPipeConnectedTimestamp(opts.geminiLogPath);
    if (pipeInfo.readable && !pipeInfo.ts) {
      logger.warn(
        "connector",
        "External PID change detected but no pipe_connected found yet",
        { bounceId, newPid: newProc.pid }
      );
    }

    connectorHealthy = true;
    stateStore.setLastConnectorPid(newProc.pid);
    stateStore.save();
    lastRestartMono = nowMono();

    setPhase("settling", {
      bounceId,
      newPid: newProc.pid,
      reason: "external_pid_change",
      settleMs: opts.connectorSettleMs,
    });
    await wait(opts.connectorSettleMs);

    setPhase("post_settle_notify", { bounceId, newPid: newProc.pid });
    mergeSessionsAndWaitersIntoPending(bounceId, "external_pid_change");
    await drainPendingWakes({ forceDue: true });
    setPhase("idle", {
      bounceId,
      remainingPending: stateStore.getPendingEntries().length,
    });
  }

  function startOrJoinRestart(reason) {
    if (!restartPromise) {
      const bounceId = nextBounceId();
      restartPromise = executeRestartCycle({ reason, bounceId })
        .catch((err) => {
          logger.error("connector", "Restart cycle failed unexpectedly", {
            bounceId,
            reason,
            err,
          });
          setPhase("idle", { bounceId, error: true });
        })
        .finally(() => {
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
      logger.info("connector", "SKIP duplicate restart_connector nonce", {
        convoId,
        nonce,
        file: base,
      });
      return Promise.resolve();
    }

    const waiter = {
      filePath,
      convoId,
      nonce,
      url:
        typeof payload.url === "string" && payload.url.trim().startsWith("http")
          ? payload.url.trim()
          : defaultUrlForConvo(convoId),
      message:
        typeof payload.message === "string" && payload.message.trim().length > 0
          ? payload.message.trim()
          : undefined,
    };

    const withinCooldown =
      lastRestartMono > 0 && nowMono() - lastRestartMono < opts.connectorCooldownMs;
    if (withinCooldown && !restartPromise && connectorHealthy) {
      logger.info("connector", "COOLDOWN skip kill; queueing direct reply", {
        convoId,
        file: base,
      });
      upsertPendingEntry({
        convoId: waiter.convoId,
        url: waiter.url,
        reason: "on_demand_cooldown_reply",
        bounceId: stateStore.getState().lastBounceId,
        customMessage: waiter.message || RESTART_WAKE_MESSAGE,
        onDemandNonce: waiter.nonce,
        onDemandFile: waiter.filePath,
      });
      stateStore.save();
      return drainPendingWakes({ forceDue: true });
    }

    pendingOnDemand.push(waiter);
    logger.info("connector", "QUEUED restart_connector", {
      convoId,
      file: base,
      waiters: pendingOnDemand.length,
    });
    return startOrJoinRestart(`on_demand:${convoId}`);
  }

  async function checkProactiveBounce() {
    if (restartPromise || checkingAge) return;
    checkingAge = true;
    try {
      const proc = await getConnectorProcess();
      if (!proc) {
        logger.debug("connector", "No main connector sidecar currently running");
        return;
      }

      const prevPid = stateStore.getState().lastConnectorPid;
      if (prevPid === null) {
        stateStore.setLastConnectorPid(proc.pid);
        stateStore.save();
        connectorHealthy = true;
        logger.info("connector", "Tracking main connector sidecar", {
          pid: proc.pid,
          ageMin: +(Math.max(0, Date.now() - proc.createdMs) / 60000).toFixed(1),
        });
        await drainPendingWakes();
        return;
      }

      if (proc.pid !== prevPid) {
        // External restart (manual End task or app crash/respawn).
        restartPromise = executeExternalRespawnCycle(prevPid, proc)
          .catch((err) => {
            logger.error("connector", "External respawn cycle failed", {
              oldPid: prevPid,
              newPid: proc.pid,
              err,
            });
            setPhase("idle", { error: true });
          })
          .finally(() => {
            restartPromise = null;
          });
        await restartPromise;
        return;
      }

      connectorHealthy = true;
      await drainPendingWakes();

      if (opts.connectorMaxAgeMin <= 0) return;

      const ageTarget =
        restartMode === "app" ? await getGeminiAppProcess() : proc;
      if (!ageTarget) {
        logger.debug("connector", "Restart target process not found for age check", {
          restartMode,
        });
        return;
      }

      const ageMs = Date.now() - ageTarget.createdMs;
      const ageMin = +(ageMs / 60000).toFixed(1);
      const maxAgeMs = opts.connectorMaxAgeMin * 60 * 1000;
      if (ageMs < maxAgeMs) {
        if (ageExceededSinceMono !== null || idleZeroSinceMono !== null) {
          logger.state("connector", phase, "idle", {
            reason: "age_reset",
            restartMode,
            pid: ageTarget.pid,
            ageMin,
          });
          ageExceededSinceMono = null;
          idleZeroSinceMono = null;
        }
        return;
      }

      const activeCount = readActiveConversationsCount(opts.geminiLogPath);
      const nowM = nowMono();
      if (ageExceededSinceMono === null) {
        ageExceededSinceMono = nowM;
        setPhase("age_grace", {
          restartMode,
          pid: ageTarget.pid,
          ageMin,
          activeConversations: activeCount ?? "unknown",
          graceSec: Math.round(opts.connectorIdleGraceMs / 1000),
          idleDebounceSec: Math.round(idleDebounceMs / 1000),
        });
      }

      if (activeCount === 0) {
        if (idleZeroSinceMono === null) {
          idleZeroSinceMono = nowM;
          setPhase("idle_debounce", {
            restartMode,
            pid: ageTarget.pid,
            ageMin,
            debounceMs: idleDebounceMs,
          });
        }
        const quietMs = nowM - idleZeroSinceMono;
        if (quietMs >= idleDebounceMs) {
          logger.info("connector", "Idle debounce satisfied; starting bounce", {
            restartMode,
            pid: ageTarget.pid,
            ageMin,
            quietMs: Math.round(quietMs),
          });
          await startOrJoinRestart(`proactive_idle:${restartMode}:${Math.round(ageMs / 60000)}m`);
          return;
        }
      } else if (idleZeroSinceMono !== null) {
        idleZeroSinceMono = null;
        setPhase("age_grace", {
          reason: "activity_resumed",
          restartMode,
          pid: ageTarget.pid,
          ageMin,
          activeConversations: activeCount ?? "unknown",
        });
      }

      const waitedMs = nowM - ageExceededSinceMono;
      if (waitedMs >= opts.connectorIdleGraceMs) {
        logger.info("connector", "Idle grace exceeded; starting forced bounce", {
          restartMode,
          pid: ageTarget.pid,
          ageMin,
          waitedMs: Math.round(waitedMs),
          activeConversations: activeCount ?? "unknown",
        });
        await startOrJoinRestart(`proactive_forced:${restartMode}:${Math.round(ageMs / 60000)}m`);
      }
    } finally {
      checkingAge = false;
    }
  }

  return {
    enqueueRestartRequest,
    checkProactiveBounce,
    drainPendingWakes,
    recordLocalActivity,
    getPhase: () => phase,
    getStateStore: () => stateStore,
  };
}
