// CDP sentinel monitor for VM-first Gemini Task sessions.
// Scans registered `mode: "vm"` sessions for a trailing machine-readable refill
// sentinel (`[[REFILL_REQ:<convo_id>:<nonce>]]`) at the end of the latest
// settled assistant response, deduplicates persistently via stateStore, and
// triggers refills via the shared refillHandler.

import { isTargetOpen, readLatestResponseState, sleep } from "./cdp-client.mjs";
import { defaultLogger } from "./logger.mjs";
import { loadRegisteredSessions } from "./session-registry.mjs";

const RETRY_BACKOFF_MS = [5000, 15000, 30000, 60000];
const DEFAULT_REOPEN_COOLDOWN_MS = 30000;

export function createSentinelMonitor({
  opts,
  sessionsDir,
  stateStore,
  refillHandler,
  inFlightConvos = new Set(),
  logger = defaultLogger,
  deps = {},
}) {
  const readLatest = deps.readLatestResponseState || readLatestResponseState;
  const checkTargetOpen = deps.isTargetOpen || isTargetOpen;
  const wait = deps.sleep || sleep;
  const nowMono = deps.nowMono || (() => performance.now());
  const watchMode = opts.watchMode || "auto";
  const reopenCooldownMs = opts.sentinelReopenCooldownMs ?? DEFAULT_REOPEN_COOLDOWN_MS;

  let scanning = false;
  const lastWarnReasonByConvo = new Map(); // convoId -> reason string (suppress spam)
  const retryStateByConvo = new Map(); // convoId -> { attempts, nextAttemptMono }
  const tabTrackByConvo = new Map(); // convoId -> { openedTargetId, lastOpenAttemptMono }

  function setWarnOnce(convoId, reason, message, fields = {}) {
    if (lastWarnReasonByConvo.get(convoId) === reason) return;
    lastWarnReasonByConvo.set(convoId, reason);
    logger.warn("sentinel", message, { convoId, reason, ...fields });
  }

  function clearWarn(convoId) {
    if (lastWarnReasonByConvo.has(convoId)) {
      lastWarnReasonByConvo.delete(convoId);
    }
  }

  function getBackoffMs(attempts) {
    const idx = Math.min(Math.max(attempts - 1, 0), RETRY_BACKOFF_MS.length - 1);
    return RETRY_BACKOFF_MS[idx];
  }

  function selectTargetSessions() {
    if (watchMode === "local") return [];
    const all = loadRegisteredSessions(sessionsDir, logger);
    if (watchMode === "vm") return all;
    return all.filter((s) => s.mode === "vm");
  }

  async function inspectAndMaybeRefill(session) {
    const { convoId } = session;
    if (inFlightConvos.has(convoId)) return;

    const retry = retryStateByConvo.get(convoId);
    if (retry && nowMono() < retry.nextAttemptMono) {
      return;
    }

    let first;
    try {
      first = await readLatest(convoId, opts.port, { logger });
    } catch (err) {
      setWarnOnce(convoId, "cdp_error", "CDP read failed while scanning sentinel", {
        err,
      });
      return;
    }

    if (!first.ok) {
      if (first.reason === "tab_not_open") {
        let track = tabTrackByConvo.get(convoId);
        if (!track) {
          track = { openedTargetId: null, lastOpenAttemptMono: 0 };
          tabTrackByConvo.set(convoId, track);
        }
        if (track.openedTargetId) {
          let stillAlive = false;
          try {
            stillAlive = await checkTargetOpen(opts.port, track.openedTargetId);
          } catch (err) {
            setWarnOnce(convoId, "cdp_list_error", "Failed checking open tab targetId", { err });
            return;
          }
          if (stillAlive) {
            setWarnOnce(
              convoId,
              "tab_redirected_or_loading",
              "Previously opened VM session tab is still open but does not match convoId (loading or redirected); not opening duplicate",
              { targetId: track.openedTargetId }
            );
            return;
          }
          track.openedTargetId = null;
        }
        const nowM = nowMono();
        if (
          track.lastOpenAttemptMono > 0 &&
          nowM - track.lastOpenAttemptMono < reopenCooldownMs
        ) {
          logger.debug("sentinel", "Waiting reopen cooldown for missing VM session tab", {
            convoId,
            remainingMs: Math.ceil(reopenCooldownMs - (nowM - track.lastOpenAttemptMono)),
          });
          return;
        }
        track.lastOpenAttemptMono = nowM;
        try {
          const opened = await readLatest(convoId, opts.port, {
            logger,
            createIfMissing: true,
            targetUrlOverride: session.url,
          });
          if (opened?.targetId) {
            track.openedTargetId = opened.targetId;
          }
          if (opened?.created) {
            clearWarn(convoId);
            logger.info("sentinel", "Opened VM session tab; waiting for load before scanning", {
              convoId,
              url: session.url,
              targetId: opened.targetId ?? null,
            });
          }
        } catch (err) {
          setWarnOnce(convoId, "reopen_error", "Failed opening missing VM session tab", {
            url: session.url,
            err,
          });
        }
      } else if (first.reason === "no_turns") {
        setWarnOnce(
          convoId,
          "no_turns",
          "No Gemini turn nodes matched DOM selector; check if Gemini web DOM changed"
        );
      } else {
        setWarnOnce(convoId, first.reason || "read_error", "Sentinel DOM read returned not ok");
      }
      return;
    }

    clearWarn(convoId);
    if (first.targetId) {
      const prev = tabTrackByConvo.get(convoId);
      tabTrackByConvo.set(convoId, {
        openedTargetId: first.targetId,
        lastOpenAttemptMono: prev?.lastOpenAttemptMono ?? 0,
      });
    }

    if (!first.isLatestModel || !first.settled || first.busy || !first.sentinel) {
      logger.debug("sentinel", "No actionable trailing sentinel", {
        convoId,
        isLatestModel: first.isLatestModel,
        settled: first.settled,
        busy: first.busy,
        turnId: first.turnId,
        hasSentinel: Boolean(first.sentinel),
      });
      return;
    }

    const { turnId, sentinel } = first;
    if (stateStore.hasSeenSentinel(convoId, turnId, sentinel.nonce)) {
      logger.debug("sentinel", "SKIP already-handled sentinel", {
        convoId,
        turnId,
        nonce: sentinel.nonce,
      });
      return;
    }

    // Re-check after idleDebounceMs to ensure generation truly settled with the same trailing sentinel.
    inFlightConvos.add(convoId);
    try {
      logger.state("sentinel", "detected", "debouncing", {
        convoId,
        turnId,
        nonce: sentinel.nonce,
        debounceMs: opts.idleDebounceMs,
      });
      await wait(opts.idleDebounceMs);

      const confirm = await readLatest(convoId, opts.port, { logger });
      if (
        !confirm.ok ||
        !confirm.isLatestModel ||
        !confirm.settled ||
        confirm.busy ||
        !confirm.sentinel ||
        confirm.turnId !== turnId ||
        confirm.sentinel.raw !== sentinel.raw
      ) {
        logger.info("sentinel", "Cancelled refill; response changed during debounce", {
          convoId,
          turnId,
          nonce: sentinel.nonce,
        });
        return;
      }

      if (stateStore.hasSeenSentinel(convoId, turnId, sentinel.nonce)) {
        return;
      }

      logger.state("sentinel", "debouncing", "sending", {
        convoId,
        turnId,
        nonce: sentinel.nonce,
      });

      const res = await refillHandler.sendDirectRefill({
        convoId,
        nonce: `sentinel:${turnId || sentinel.nonce}`,
        url: session.url,
        message: opts.sentinelRefillMessage,
        source: "sentinel",
      });

      if (res.limitReached) {
        logger.error("sentinel", "Max refills reached; marking turn seen to avoid error loop", {
          convoId,
          turnId,
          nonce: sentinel.nonce,
          maxRefills: opts.maxRefills,
        });
        stateStore.recordSeenSentinel(convoId, turnId, sentinel.nonce);
        stateStore.save();
        retryStateByConvo.delete(convoId);
        return;
      }

      stateStore.recordSeenSentinel(convoId, turnId, sentinel.nonce);
      stateStore.save();
      retryStateByConvo.delete(convoId);
      logger.state("sentinel", "sending", "ok", {
        convoId,
        turnId,
        nonce: sentinel.nonce,
        skippedDuplicate: Boolean(res.skippedDuplicate),
        refillCount: res.refillCount,
      });
    } catch (err) {
      const prev = retryStateByConvo.get(convoId)?.attempts || 0;
      const attempts = prev + 1;
      const delayMs = getBackoffMs(attempts);
      retryStateByConvo.set(convoId, {
        attempts,
        nextAttemptMono: nowMono() + delayMs,
      });
      logger.warn("sentinel", "Sentinel refill failed; scheduled retry", {
        convoId,
        turnId,
        nonce: sentinel.nonce,
        attempts,
        retryInMs: delayMs,
        err,
      });
    } finally {
      inFlightConvos.delete(convoId);
    }
  }

  async function scanOnce() {
    if (scanning || watchMode === "local") return;
    scanning = true;
    try {
      const sessions = selectTargetSessions();
      const activeIds = new Set(sessions.map((s) => s.convoId));
      for (const id of tabTrackByConvo.keys()) {
        if (!activeIds.has(id)) tabTrackByConvo.delete(id);
      }
      for (const id of lastWarnReasonByConvo.keys()) {
        if (!activeIds.has(id)) lastWarnReasonByConvo.delete(id);
      }
      for (const id of retryStateByConvo.keys()) {
        if (!activeIds.has(id)) retryStateByConvo.delete(id);
      }
      if (sessions.length === 0) return;
      await Promise.allSettled(sessions.map((s) => inspectAndMaybeRefill(s)));
    } finally {
      scanning = false;
    }
  }

  return { scanOnce };
}
