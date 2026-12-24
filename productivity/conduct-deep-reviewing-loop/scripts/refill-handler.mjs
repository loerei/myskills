// Per-conversation refill queue handler (enforces 10-subagent/turn refill limits).
// Runs distinct convoIds concurrently while serializing requests per convoId.

import fs from "node:fs";
import path from "node:path";
import { sendMessageToTab, sleep } from "./cdp-client.mjs";
import { defaultLogger } from "./logger.mjs";

export const DEFAULT_REFILL_MESSAGE =
  "Refilled. Read host/State.md, re-read the active Gemini Task guides, and continue.";

export function createRefillHandler({ opts, moveToFailed, logger = defaultLogger }) {
  const convoState = new Map(); // convoId -> { refills, lastSentMono, seenNonces: Set<string> }

  function getState(convoId) {
    let st = convoState.get(convoId);
    if (!st) {
      st = { refills: 0, lastSentMono: 0, seenNonces: new Set() };
      convoState.set(convoId, st);
    }
    return st;
  }

  async function sendDirectRefill({
    convoId,
    nonce,
    url,
    message,
    source = "sentinel",
    label = nonce,
  }) {
    const resolvedMessage =
      typeof message === "string" && message.trim().length > 0
        ? message.trim()
        : DEFAULT_REFILL_MESSAGE;
    const targetUrlOverride =
      typeof url === "string" && url.trim().startsWith("http")
        ? url.trim()
        : undefined;
    const st = getState(convoId);

    if (st.seenNonces.has(nonce)) {
      logger.info("refill", "SKIP duplicate nonce", { convoId, nonce, source, label });
      return { skippedDuplicate: true, refillCount: st.refills };
    }
    if (st.refills >= opts.maxRefills) {
      logger.state("refill", "queued", "limit_failed", {
        convoId,
        source,
        label,
        refills: st.refills,
        maxRefills: opts.maxRefills,
      });
      return {
        limitReached: true,
        refillCount: st.refills,
        reason: `Reached max refills (${opts.maxRefills}) for convoId ${convoId}`,
      };
    }

    const elapsed = st.lastSentMono > 0 ? performance.now() - st.lastSentMono : Infinity;
    if (elapsed < opts.minIntervalMs) {
      const waitMs = Math.ceil(opts.minIntervalMs - elapsed);
      logger.state("refill", "queued", "waiting_cooldown", {
        convoId,
        source,
        label,
        waitMs,
      });
      await sleep(waitMs);
    }

    logger.state("refill", "ready", "sending", {
      convoId,
      source,
      label,
      attempt: `${st.refills + 1}/${opts.maxRefills}`,
    });
    const res = await sendMessageToTab(convoId, resolvedMessage, {
      port: opts.port,
      targetUrlOverride,
      createIfMissing: true,
      waitForIdle: true,
      waitTimeoutMs: opts.waitTimeoutMs,
      idleDebounceMs: opts.idleDebounceMs,
      pollMs: opts.pollMs,
      logger,
    });
    st.refills += 1;
    st.lastSentMono = performance.now();
    st.seenNonces.add(nonce);
    logger.state("refill", "sending", "ok", {
      convoId,
      source,
      label,
      refillCount: st.refills,
      strategy: res.strategy,
      clicked: res.clicked,
      busyNow: res.busyNow,
    });
    return {
      ok: true,
      refillCount: st.refills,
      strategy: res.strategy,
      clicked: res.clicked,
      busyNow: res.busyNow,
    };
  }

  async function processRefillRequest(filePath, payload) {
    const { convoId, nonce } = payload;
    const base = path.basename(filePath);
    const res = await sendDirectRefill({
      convoId,
      nonce,
      url: payload.url,
      message: payload.message,
      source: "queue",
      label: base,
    });
    if (res.limitReached) {
      moveToFailed(filePath, res.reason);
      return;
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  return { processRefillRequest, sendDirectRefill };
}
