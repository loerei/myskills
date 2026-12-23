// Per-conversation refill queue handler (enforces 10-subagent/turn refill limits).
// Runs distinct convoIds concurrently while serializing requests per convoId.

import fs from "node:fs";
import path from "node:path";
import { sendMessageToTab, sleep } from "./cdp-client.mjs";
import { defaultLogger } from "./logger.mjs";

export const DEFAULT_REFILL_MESSAGE =
  "Refilled. Read host/State.md, re-read the Host guides, and continue.";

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

  async function processRefillRequest(filePath, payload) {
    const { convoId, nonce } = payload;
    const message =
      typeof payload.message === "string" && payload.message.trim().length > 0
        ? payload.message.trim()
        : DEFAULT_REFILL_MESSAGE;
    const targetUrlOverride =
      typeof payload.url === "string" && payload.url.trim().startsWith("http")
        ? payload.url.trim()
        : undefined;
    const base = path.basename(filePath);
    const st = getState(convoId);

    if (st.seenNonces.has(nonce)) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      logger.info("refill", "SKIP duplicate nonce", { convoId, nonce, file: base });
      return;
    }
    if (st.refills >= opts.maxRefills) {
      logger.state("refill", "queued", "limit_failed", {
        convoId,
        file: base,
        refills: st.refills,
        maxRefills: opts.maxRefills,
      });
      moveToFailed(
        filePath,
        `Reached max refills (${opts.maxRefills}) for convoId ${convoId}`
      );
      return;
    }

    const elapsed = st.lastSentMono > 0 ? performance.now() - st.lastSentMono : Infinity;
    if (elapsed < opts.minIntervalMs) {
      const waitMs = Math.ceil(opts.minIntervalMs - elapsed);
      logger.state("refill", "queued", "waiting_cooldown", {
        convoId,
        file: base,
        waitMs,
      });
      await sleep(waitMs);
    }

    logger.state("refill", "ready", "sending", {
      convoId,
      file: base,
      attempt: `${st.refills + 1}/${opts.maxRefills}`,
    });
    const res = await sendMessageToTab(convoId, message, {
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
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    logger.state("refill", "sending", "ok", {
      convoId,
      file: base,
      refillCount: st.refills,
      strategy: res.strategy,
      clicked: res.clicked,
      busyNow: res.busyNow,
    });
  }

  return { processRefillRequest };
}
