// Per-conversation refill queue handler (enforces 10-subagent/turn refill limits).
// Runs distinct convoIds concurrently while serializing requests per convoId.

import fs from "node:fs";
import path from "node:path";
import { log, sendMessageToTab, sleep } from "./cdp-client.mjs";

export const DEFAULT_REFILL_MESSAGE =
  "Refilled. Read host/State.md, re-read the Host guides, and continue.";

export function createRefillHandler({ opts, moveToFailed }) {
  const convoState = new Map(); // convoId -> { refills, lastSentAt, seenNonces: Set<string> }

  function getState(convoId) {
    let st = convoState.get(convoId);
    if (!st) {
      st = { refills: 0, lastSentAt: 0, seenNonces: new Set() };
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
      log(`SKIP duplicate refill nonce ${nonce} for ${convoId} (${base})`);
      return;
    }
    if (st.refills >= opts.maxRefills) {
      moveToFailed(
        filePath,
        `Reached max refills (${opts.maxRefills}) for convoId ${convoId}`
      );
      return;
    }

    const elapsed = Date.now() - st.lastSentAt;
    if (st.lastSentAt > 0 && elapsed < opts.minIntervalMs) {
      await sleep(opts.minIntervalMs - elapsed);
    }

    log(
      `SENDING refill #${st.refills + 1}/${opts.maxRefills} -> ${convoId} (${base})`
    );
    const res = await sendMessageToTab(convoId, message, {
      port: opts.port,
      targetUrlOverride,
      createIfMissing: true,
      waitForIdle: true,
      waitTimeoutMs: opts.waitTimeoutMs,
      idleDebounceMs: opts.idleDebounceMs,
      pollMs: opts.pollMs,
    });
    st.refills += 1;
    st.lastSentAt = Date.now();
    st.seenNonces.add(nonce);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    log(
      `OK ${convoId} refill #${st.refills} (clicked=${res.clicked}, busyNow=${res.busyNow})`
    );
  }

  return { processRefillRequest };
}
