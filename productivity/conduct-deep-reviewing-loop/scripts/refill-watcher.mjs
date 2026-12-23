#!/usr/bin/env node
// Host-side CDP refill queue watcher for Gemini Task sessions.
// Watches a flat queue directory (<queueDir>/*.json) so multiple concurrent
// review sessions can request turn refills without overwriting each other.
//
// Request JSON schema:
//   {
//     "convoId": "<gemini-conversation-id>",
//     "nonce": "<unique-request-id>",
//     "url": "https://gemini.google.com/u/0/app/<gemini-conversation-id>", // optional, used only if no tab is open
//     "message": "Refilled. Read host/State.md, re-read the Host guides, and continue." // optional
//   }
//
// Zero external dependencies (requires Node.js 22+ with global fetch & WebSocket).

import fs from "node:fs";
import path from "node:path";

const DEFAULT_MESSAGE =
  "Refilled. Read host/State.md, re-read the Host guides, and continue.";

function parseArgs(argv) {
  const opts = {
    dir: "D:\\tmp\\gemini-refill-queue",
    port: 9222,
    maxRefills: 30,
    minIntervalMs: 5000,
    pollMs: 1000,
    idleDebounceMs: 1500,
    waitTimeoutMs: 180000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${a}`);
      }
      return argv[++i];
    };
    if (a === "--dir") opts.dir = next();
    else if (a === "--port") opts.port = Number(next());
    else if (a === "--max-refills") opts.maxRefills = Number(next());
    else if (a === "--min-interval") opts.minIntervalMs = Number(next());
    else if (a === "--poll-ms") opts.pollMs = Number(next());
    else if (a === "--idle-debounce-ms") opts.idleDebounceMs = Number(next());
    else if (a === "--wait-timeout-ms") opts.waitTimeoutMs = Number(next());
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node refill-watcher.mjs [--dir <path>] [--port 9222] [--max-refills 30] [--min-interval 5000] [--poll-ms 1000] [--idle-debounce-ms 1500] [--wait-timeout-ms 180000]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const failedDir = path.join(opts.dir, "failed");
fs.mkdirSync(opts.dir, { recursive: true });
fs.mkdirSync(failedDir, { recursive: true });

// Per-conversation state: keeps concurrent sessions isolated.
const convoState = new Map(); // convoId -> { refills, lastSentAt, seenNonces: Set<string> }
const inFlightConvos = new Set();
const inFlightFiles = new Set();

function getState(convoId) {
  let st = convoState.get(convoId);
  if (!st) {
    st = { refills: 0, lastSentAt: 0, seenNonces: new Set() };
    convoState.set(convoId, st);
  }
  return st;
}

function log(msg) {
  const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
  console.log(`[${ts}] ${msg}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function moveToFailed(filePath, reason) {
  const base = path.basename(filePath);
  const stamp = Date.now();
  const dest = path.join(failedDir, `${stamp}-${base}`);
  try {
    if (fs.existsSync(filePath)) {
      fs.renameSync(filePath, dest);
    }
    fs.writeFileSync(`${dest}.err.txt`, `${reason}\n`, "utf8");
  } catch (err) {
    log(`ERROR moving failed file ${base}: ${err.message}`);
  }
  log(`FAILED ${base} -> failed/${path.basename(dest)} (${reason})`);
}

async function openCdp(convoId, targetUrlOverride) {
  const listRes = await fetch(`http://127.0.0.1:${opts.port}/json/list`);
  if (!listRes.ok) {
    throw new Error(`CDP /json/list returned HTTP ${listRes.status}`);
  }
  const targets = await listRes.json();
  let target = targets.find(
    (t) => t.type === "page" && typeof t.url === "string" && t.url.includes(convoId)
  );
  let created = false;
  if (!target) {
    const newUrl =
      targetUrlOverride || `https://gemini.google.com/u/0/app/${encodeURIComponent(convoId)}`;
    const newRes = await fetch(
      `http://127.0.0.1:${opts.port}/json/new?${encodeURIComponent(newUrl)}`,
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
    ws.addEventListener("error", (e) => reject(e?.error || new Error("WebSocket error")), {
      once: true,
    });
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

// Language-agnostic busy check:
// 1. Exact Material glyph text inside button spans ('stop', 'stop_circle', 'square').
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
  range.selectNodeContents(box);
  sel.removeAllRanges();
  sel.addRange(range);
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

async function waitUntilIdle(client, convoId) {
  const start = Date.now();
  let idleSince = null;
  while (Date.now() - start < opts.waitTimeoutMs) {
    const busy = await client.evalJs(CHECK_BUSY_JS);
    if (!busy) {
      if (idleSince === null) idleSince = Date.now();
      if (Date.now() - idleSince >= opts.idleDebounceMs) {
        return;
      }
      await sleep(Math.min(500, opts.idleDebounceMs));
    } else {
      idleSince = null;
      await sleep(opts.pollMs);
    }
  }
  throw new Error(
    `Timed out after ${opts.waitTimeoutMs}ms waiting for tab "${convoId}" to become idle`
  );
}

async function waitForInputReady(client, convoId, timeoutMs = 30000) {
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

async function sendRefill(convoId, message, targetUrlOverride) {
  const client = await openCdp(convoId, targetUrlOverride);
  try {
    if (client.created) {
      await waitForInputReady(client, convoId);
    }
    await waitUntilIdle(client, convoId);

    const focused = await client.evalJs(FOCUS_AND_SELECT_INPUT_JS);
    if (!focused) {
      throw new Error('Could not find div[role="textbox"][contenteditable="true"]');
    }

    await client.send("Input.insertText", { text: message });
    await sleep(300);

    const inserted = await client.evalJs(READ_INPUT_JS);
    if (!inserted || !inserted.includes(message.slice(0, Math.min(20, message.length)))) {
      throw new Error(`Input verification failed after insertText (got: ${JSON.stringify(inserted)})`);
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
    if (remaining && !busyNow) {
      throw new Error(`Message did not clear input box after send (remaining: ${JSON.stringify(remaining)})`);
    }
    return { clicked, busyNow };
  } finally {
    client.close();
  }
}

async function processRequest(filePath, payload) {
  const { convoId, nonce } = payload;
  const message =
    typeof payload.message === "string" && payload.message.trim().length > 0
      ? payload.message.trim()
      : DEFAULT_MESSAGE;
  const base = path.basename(filePath);
  const st = getState(convoId);

  if (st.seenNonces.has(nonce)) {
    fs.unlinkSync(filePath);
    log(`SKIP duplicate nonce ${nonce} for ${convoId} (${base})`);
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

  const targetUrlOverride =
    typeof payload.url === "string" && payload.url.trim().startsWith("http")
      ? payload.url.trim()
      : undefined;
  log(`SENDING refill #${st.refills + 1}/${opts.maxRefills} -> ${convoId} (${base})`);
  const res = await sendRefill(convoId, message, targetUrlOverride);
  st.refills += 1;
  st.lastSentAt = Date.now();
  st.seenNonces.add(nonce);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  log(
    `OK ${convoId} refill #${st.refills} (clicked=${res.clicked}, busyNow=${res.busyNow})`
  );
}

function scanQueue() {
  let entries;
  try {
    entries = fs.readdirSync(opts.dir, { withFileTypes: true });
  } catch (err) {
    log(`ERROR reading queue dir: ${err.message}`);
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
      // Wait one tick only if file was just modified; otherwise quarantine bad JSON.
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
    if (inFlightConvos.has(convoId)) continue; // serialize per convoId, parallelize across convoIds

    inFlightFiles.add(filePath);
    inFlightConvos.add(convoId);
    processRequest(filePath, { ...payload, convoId, nonce: payload.nonce.trim() })
      .catch((err) => moveToFailed(filePath, err.message))
      .finally(() => {
        inFlightFiles.delete(filePath);
        inFlightConvos.delete(convoId);
      });
  }
}

log(`Watching queue: ${opts.dir}`);
log(
  `CDP port: ${opts.port} | maxRefills/convo: ${opts.maxRefills} | minInterval: ${opts.minIntervalMs}ms | idleDebounce: ${opts.idleDebounceMs}ms`
);

const timer = setInterval(scanQueue, opts.pollMs);
scanQueue();

process.on("SIGINT", () => {
  clearInterval(timer);
  log("Watcher stopped.");
  process.exit(0);
});
