// Shared Chrome DevTools Protocol (CDP) helpers for Gemini web tabs.
// Zero external dependencies (Node.js 22+ built-in fetch & WebSocket).

import { defaultLogger } from "./logger.mjs";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function log(msg, fields) {
  defaultLogger.info("cdp", msg, fields);
}

const convoLocks = new Map(); // convoId -> Promise chain

export function withConvoLock(convoId, fn) {
  const prev = convoLocks.get(convoId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  convoLocks.set(convoId, next);
  return next.finally(() => {
    if (convoLocks.get(convoId) === next) {
      convoLocks.delete(convoId);
    }
  });
}

// Language-agnostic busy check:
// 1. Exact Material glyph text inside visible button spans ('stop', 'stop_circle', 'square').
// 2. Fallback aria-label check for EN/VI stop wording.
const CHECK_BUSY_JS = `(() => {
  const STOP_GLYPHS = new Set(['stop', 'stop_circle', 'square']);
  const buttons = Array.from(document.querySelectorAll('button'));
  return buttons.some((b) => {
    if (b.offsetParent === null) return false;
    const spans = Array.from(b.querySelectorAll('span'));
    if (spans.some((s) => STOP_GLYPHS.has((s.textContent || '').trim()))) {
      return true;
    }
    const label = (b.getAttribute('aria-label') || '').trim().toLowerCase();
    return /^(stop|ngừng|dừng)\\b/.test(label);
  });
})()`;

const FOCUS_AND_SELECT_INPUT_JS = `(() => {
  const box = document.querySelector('div[role="textbox"][contenteditable="true"]');
  if (!box) return false;
  box.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  const hasContent = (box.innerText || '').trim().length > 0;
  if (hasContent) {
    range.selectNodeContents(box);
  } else {
    // Lexical expects the caret inside the paragraph node rather than selecting <p><br></p>.
    const target = box.querySelector('p') || box;
    range.setStart(target, 0);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
  return true;
})()`;

// Language-agnostic send button click:
// 1. Exact Material glyph 'arrow_upward' inside an enabled visible button.
// 2. Fallback aria-label containing 'send' or 'gửi'.
const CLICK_SEND_JS = `(() => {
  const buttons = Array.from(document.querySelectorAll('button'));
  const isEnabled = (b) => b.offsetParent !== null && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  let btn = buttons.find((b) => {
    if (!isEnabled(b)) return false;
    const spans = Array.from(b.querySelectorAll('span'));
    return spans.some((s) => (s.textContent || '').trim() === 'arrow_upward');
  });
  if (!btn) {
    btn = buttons.find((b) => {
      if (!isEnabled(b)) return false;
      const label = (b.getAttribute('aria-label') || '').toLowerCase();
      return label.includes('send') || label.includes('gửi');
    });
  }
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const READ_INPUT_JS = `(() => {
  const box = document.querySelector('div[role="textbox"][contenteditable="true"]');
  return box ? (box.innerText || '').trim() : null;
})()`;

// Language-agnostic reader for the latest conversation turn on Gemini web.
// Relies on semantic attributes verified on live DOM (`section[data-test-id="user-query"]`,
// `section[data-test-id="model-response"]`, `data-turn-status="settled"`,
// `div[data-model-response-turn-id]`, excluding `div[data-testid="chat-response-action-bar"]`).
const READ_LATEST_RESPONSE_JS = `(() => {
  const STOP_GLYPHS = new Set(['stop', 'stop_circle', 'square']);
  const buttons = Array.from(document.querySelectorAll('button'));
  const busy = buttons.some((b) => {
    if (b.offsetParent === null) return false;
    const spans = Array.from(b.querySelectorAll('span'));
    if (spans.some((s) => STOP_GLYPHS.has((s.textContent || '').trim()))) {
      return true;
    }
    const label = (b.getAttribute('aria-label') || '').trim().toLowerCase();
    return /^(stop|ngừng|dừng)\\b/.test(label);
  });

  const turns = Array.from(
    document.querySelectorAll('section[data-test-id="user-query"], section[data-test-id="model-response"]')
  );
  if (turns.length === 0) {
    return { ok: false, reason: 'no_turns', busy };
  }
  const last = turns[turns.length - 1];
  const testId = last.getAttribute('data-test-id');
  if (testId !== 'model-response') {
    return { ok: true, isLatestModel: false, settled: false, busy, turnId: null, text: '' };
  }
  const turnStatus = (last.getAttribute('data-turn-status') || '').trim();
  const settled = turnStatus === 'settled';
  const turnNode = last.querySelector('[data-model-response-turn-id]');
  const turnId = turnNode ? turnNode.getAttribute('data-model-response-turn-id') : null;
  let text = '';
  if (turnNode) {
    const copyHosts = Array.from(turnNode.querySelectorAll('[data-inline-copy-host]'));
    const textRoot = copyHosts.length > 0 ? copyHosts[copyHosts.length - 1] : turnNode;
    text = (textRoot.innerText || '').trim();
  }
  return { ok: true, isLatestModel: true, settled, turnStatus, busy, turnId, text };
})()`;

const SENTINEL_LINE_RE = /^\[\[REFILL_REQ:([A-Za-z0-9-]+):([A-Za-z0-9-]{1,64})\]\]$/;

export function parseTrailingSentinel(text, expectedConvoId) {
  if (typeof text !== "string" || !text.trim() || !expectedConvoId) return null;
  const lines = text.split(/\r?\n/);
  let lastLine = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed.length > 0) {
      lastLine = trimmed;
      break;
    }
  }
  if (!lastLine) return null;
  const m = SENTINEL_LINE_RE.exec(lastLine);
  if (!m) return null;
  if (m[1] !== expectedConvoId) return null;
  return { convoId: m[1], nonce: m[2], raw: lastLine };
}

export async function isTargetOpen(port, targetId) {
  if (!targetId) return false;
  const targets = await listPageTargets(port);
  return targets.some((t) => t.id === targetId);
}

export async function readLatestResponseState(
  convoId,
  port,
  { logger = defaultLogger, createIfMissing = false, targetUrlOverride } = {}
) {
  const client = await openCdp(convoId, {
    port,
    targetUrlOverride,
    createIfMissing,
    logger,
  });
  if (!client) {
    return { ok: false, reason: "tab_not_open", busy: false };
  }
  const targetId = client.target?.id ?? null;
  const created = Boolean(client.created);
  try {
    if (created) {
      return {
        ok: false,
        reason: "tab_opened",
        busy: false,
        created: true,
        targetId,
      };
    }
    const raw = await client.evalJs(READ_LATEST_RESPONSE_JS);
    if (!raw || !raw.ok) {
      return {
        ok: false,
        reason: raw?.reason || "invalid_eval",
        busy: Boolean(raw?.busy),
        created,
        targetId,
      };
    }
    if (!raw.isLatestModel) {
      return {
        ok: true,
        isLatestModel: false,
        settled: false,
        busy: Boolean(raw.busy),
        turnId: null,
        lastLine: "",
        sentinel: null,
        created,
        targetId,
      };
    }
    const text = typeof raw.text === "string" ? raw.text : "";
    const nonEmptyLines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = nonEmptyLines.length > 0 ? nonEmptyLines[nonEmptyLines.length - 1] : "";
    const sentinel = parseTrailingSentinel(text, convoId);
    return {
      ok: true,
      isLatestModel: true,
      settled: Boolean(raw.settled),
      turnStatus: raw.turnStatus || "",
      busy: Boolean(raw.busy),
      turnId: raw.turnId || null,
      textTail: text.slice(-240),
      lastLine,
      sentinel,
      created,
      targetId,
    };
  } finally {
    client.close();
  }
}

export async function listPageTargets(port) {
  const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!listRes.ok) {
    throw new Error(`CDP /json/list returned HTTP ${listRes.status}`);
  }
  const targets = await listRes.json();
  return targets.filter((t) => t.type === "page" && typeof t.url === "string");
}

export async function openCdp(
  convoId,
  { port, targetUrlOverride, createIfMissing = true, logger = defaultLogger }
) {
  const targets = await listPageTargets(port);
  const matches = targets.filter((t) => t.url.includes(convoId));
  let target = matches[0];
  let created = false;

  if (matches.length > 1) {
    logger.warn("cdp", "Multiple open tabs match convoId; picking first target", {
      convoId,
      tabCount: matches.length,
      chosenTargetId: target?.id ?? "unknown",
    });
  }

  if (!target) {
    if (!createIfMissing) return null;
    const newUrl =
      targetUrlOverride ||
      `https://gemini.google.com/u/0/app/${encodeURIComponent(convoId)}`;
    const newRes = await fetch(
      `http://127.0.0.1:${port}/json/new?${encodeURIComponent(newUrl)}`,
      { method: "PUT" }
    );
    if (!newRes.ok) {
      throw new Error(`CDP /json/new returned HTTP ${newRes.status} for ${newUrl}`);
    }
    target = await newRes.json();
    created = true;
    logger.info("cdp", "OPENED new tab", { convoId, url: newUrl });
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener(
      "error",
      (e) => reject(e?.error || new Error("WebSocket error")),
      { once: true }
    );
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalJs(expression) {
    const res = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page JS error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  return { target, created, send, evalJs, close: () => ws.close() };
}

export async function waitForInputReady(client, convoId, timeoutMs = 30000) {
  const startMono = performance.now();
  while (performance.now() - startMono < timeoutMs) {
    const ready = await client.evalJs(
      `Boolean(document.querySelector('div[role="textbox"][contenteditable="true"]'))`
    );
    if (ready) return;
    await sleep(500);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for input box on tab "${convoId}"`
  );
}

export async function waitUntilIdle(
  client,
  convoId,
  { waitTimeoutMs = 180000, idleDebounceMs = 1500, pollMs = 1000 } = {}
) {
  const startMono = performance.now();
  let idleSinceMono = null;
  while (performance.now() - startMono < waitTimeoutMs) {
    const busy = await client.evalJs(CHECK_BUSY_JS);
    if (!busy) {
      if (idleSinceMono === null) idleSinceMono = performance.now();
      if (performance.now() - idleSinceMono >= idleDebounceMs) {
        return;
      }
      await sleep(Math.min(500, idleDebounceMs));
    } else {
      idleSinceMono = null;
      await sleep(pollMs);
    }
  }
  throw new Error(
    `Timed out after ${waitTimeoutMs}ms waiting for tab "${convoId}" to become idle`
  );
}

export function verifySendOutcome({ remaining, probe, busyNow, clicked, waitForIdle }) {
  const stillContainsProbe = Boolean(remaining && probe && remaining.includes(probe));
  if (stillContainsProbe) {
    throw new Error(
      `Message did not clear input box after send (clicked=${clicked}, busyNow=${busyNow}, remaining=${JSON.stringify(remaining.slice(0, 80))})`
    );
  }
  if (waitForIdle && remaining && !busyNow) {
    throw new Error(
      `Message left unexpected text in input box after send (clicked=${clicked}, remaining=${JSON.stringify(remaining.slice(0, 80))})`
    );
  }
}

export async function isTabBusy(
  convoId,
  port,
  { createIfMissing = false, targetUrlOverride, logger = defaultLogger } = {}
) {
  const client = await openCdp(convoId, {
    port,
    targetUrlOverride,
    createIfMissing,
    logger,
  });
  if (!client) return { open: false, busy: false, created: false };
  try {
    if (client.created) {
      await waitForInputReady(client, convoId);
      // Give the newly opened Gemini tab a moment to hydrate turn/stop state.
      await sleep(1500);
    }
    const busy = Boolean(await client.evalJs(CHECK_BUSY_JS));
    return { open: true, busy, created: client.created };
  } finally {
    client.close();
  }
}

export async function sendMessageToTab(
  convoId,
  message,
  {
    port,
    targetUrlOverride,
    createIfMissing = true,
    waitForIdle = true,
    waitTimeoutMs = 180000,
    idleDebounceMs = 1500,
    pollMs = 1000,
    logger = defaultLogger,
  }
) {
  return withConvoLock(convoId, async () => {
    logger.debug("cdp", "STATE idle -> opening", {
      convoId,
      createIfMissing,
      waitForIdle,
    });
    const client = await openCdp(convoId, {
      port,
      targetUrlOverride,
      createIfMissing,
      logger,
    });
    if (!client) {
      throw new Error(`No open page target matching convoId "${convoId}"`);
    }
    try {
      if (client.created) {
        await waitForInputReady(client, convoId);
      }
      if (waitForIdle) {
        logger.debug("cdp", "STATE opening -> waiting_idle", { convoId });
        await waitUntilIdle(client, convoId, {
          waitTimeoutMs,
          idleDebounceMs,
          pollMs,
        });
      }

      const wasBusy = Boolean(await client.evalJs(CHECK_BUSY_JS));
      const probe = message.slice(0, Math.min(20, message.length));
      const hasProbe = (txt) => Boolean(txt && txt.includes(probe));
      let strategy = "input_insertText";

      // Keep the tab emulated as focused so Lexical processes input while running in background.
      let focusEmulated = false;
      try {
        await client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        focusEmulated = true;
      } catch {
        // Older/unsupported targets proceed without focus emulation.
      }

      try {
        const tryFocus = async () => {
          const ok = await client.evalJs(FOCUS_AND_SELECT_INPUT_JS);
          if (!ok) {
            throw new Error('Could not find div[role="textbox"][contenteditable="true"]');
          }
          await sleep(100);
        };

        logger.debug("cdp", "STATE ready -> inserting", { convoId, wasBusy });

        // Strategy 1: CDP Input.insertText
        await tryFocus();
        await client.send("Input.insertText", { text: message });
        await sleep(300);
        let inserted = await client.evalJs(READ_INPUT_JS);

        // Strategy 2: execCommand('insertText') fallback (works around dropped CDP input on hidden Lexical tabs)
        if (!hasProbe(inserted)) {
          strategy = "execCommand";
          await tryFocus();
          await client.evalJs(
            `document.execCommand('insertText', false, ${JSON.stringify(message)})`
          );
          await sleep(300);
          inserted = await client.evalJs(READ_INPUT_JS);
        }

        // Strategy 3: Last-resort bringToFront + Input.insertText
        if (!hasProbe(inserted)) {
          strategy = "bringToFront_insertText";
          logger.warn("cdp", "Falling back to Page.bringToFront", { convoId });
          await client.send("Page.bringToFront");
          await sleep(150);
          await tryFocus();
          await client.send("Input.insertText", { text: message });
          await sleep(300);
          inserted = await client.evalJs(READ_INPUT_JS);
        }

        if (!hasProbe(inserted)) {
          throw new Error(
            `Input verification failed after ${strategy} (got: ${JSON.stringify(inserted)})`
          );
        }
      } finally {
        if (focusEmulated) {
          await client
            .send("Emulation.setFocusEmulationEnabled", { enabled: false })
            .catch(() => {});
        }
      }

      logger.debug("cdp", "STATE inserting -> submitting", { convoId, strategy });
      const clicked = Boolean(await client.evalJs(CLICK_SEND_JS));
      if (!clicked) {
        await client.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
        await client.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      }

      await sleep(800);
      const remaining = await client.evalJs(READ_INPUT_JS);
      const busyNow = Boolean(await client.evalJs(CHECK_BUSY_JS));

      // Always verify the message actually left the input box (even when waitForIdle is false).
      verifySendOutcome({ remaining, probe, busyNow, clicked, waitForIdle });

      logger.debug("cdp", "STATE submitting -> verified", {
        convoId,
        strategy,
        clicked,
        wasBusy,
        busyNow,
      });
      return { clicked, busyNow, wasBusy, strategy, created: client.created };
    } finally {
      client.close();
    }
  });
}
