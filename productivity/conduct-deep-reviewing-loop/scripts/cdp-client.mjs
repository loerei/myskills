// Shared Chrome DevTools Protocol (CDP) helpers for Gemini web tabs.
// Zero external dependencies (Node.js 22+ built-in fetch & WebSocket).

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function log(msg) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  console.log(`[${ts}] ${msg}`);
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
  { port, targetUrlOverride, createIfMissing = true }
) {
  const targets = await listPageTargets(port);
  let target = targets.find((t) => t.url.includes(convoId));
  let created = false;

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
    log(`OPENED new tab for ${convoId}: ${newUrl}`);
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
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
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
  const start = Date.now();
  let idleSince = null;
  while (Date.now() - start < waitTimeoutMs) {
    const busy = await client.evalJs(CHECK_BUSY_JS);
    if (!busy) {
      if (idleSince === null) idleSince = Date.now();
      if (Date.now() - idleSince >= idleDebounceMs) {
        return;
      }
      await sleep(Math.min(500, idleDebounceMs));
    } else {
      idleSince = null;
      await sleep(pollMs);
    }
  }
  throw new Error(
    `Timed out after ${waitTimeoutMs}ms waiting for tab "${convoId}" to become idle`
  );
}

export async function isTabBusy(
  convoId,
  port,
  { createIfMissing = false, targetUrlOverride } = {}
) {
  const client = await openCdp(convoId, {
    port,
    targetUrlOverride,
    createIfMissing,
  });
  if (!client) return { open: false, busy: false };
  try {
    if (client.created) {
      await waitForInputReady(client, convoId);
      // Give the newly opened Gemini tab a moment to hydrate turn/stop state.
      await sleep(1500);
    }
    const busy = Boolean(await client.evalJs(CHECK_BUSY_JS));
    return { open: true, busy };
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
  }
) {
  return withConvoLock(convoId, async () => {
    const client = await openCdp(convoId, {
      port,
      targetUrlOverride,
      createIfMissing,
    });
    if (!client) {
      throw new Error(`No open page target matching convoId "${convoId}"`);
    }
    try {
      if (client.created) {
        await waitForInputReady(client, convoId);
      }
      if (waitForIdle) {
        await waitUntilIdle(client, convoId, {
          waitTimeoutMs,
          idleDebounceMs,
          pollMs,
        });
      }

      const probe = message.slice(0, Math.min(20, message.length));
      const hasProbe = (txt) => Boolean(txt && txt.includes(probe));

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

        // Strategy 1: CDP Input.insertText
        await tryFocus();
        await client.send("Input.insertText", { text: message });
        await sleep(300);
        let inserted = await client.evalJs(READ_INPUT_JS);

        // Strategy 2: execCommand('insertText') fallback (works around dropped CDP input on hidden Lexical tabs)
        if (!hasProbe(inserted)) {
          await tryFocus();
          await client.evalJs(`document.execCommand('insertText', false, ${JSON.stringify(message)})`);
          await sleep(300);
          inserted = await client.evalJs(READ_INPUT_JS);
        }

        // Strategy 3: Last-resort bringToFront + Input.insertText
        if (!hasProbe(inserted)) {
          log(`WARN falling back to Page.bringToFront for ${convoId}`);
          await client.send("Page.bringToFront");
          await sleep(150);
          await tryFocus();
          await client.send("Input.insertText", { text: message });
          await sleep(300);
          inserted = await client.evalJs(READ_INPUT_JS);
        }

        if (!hasProbe(inserted)) {
          throw new Error(
            `Input verification failed after insertText (got: ${JSON.stringify(inserted)})`
          );
        }
      } finally {
        if (focusEmulated) {
          await client
            .send("Emulation.setFocusEmulationEnabled", { enabled: false })
            .catch(() => {});
        }
      }

      const clicked = await client.evalJs(CLICK_SEND_JS);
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
      const busyNow = await client.evalJs(CHECK_BUSY_JS);
      if (waitForIdle && remaining && !busyNow) {
        throw new Error(
          `Message did not clear input box after send (remaining: ${JSON.stringify(remaining)})`
        );
      }
      return { clicked, busyNow };
    } finally {
      client.close();
    }
  });
}
