// Shared session registry loader for queue-based local sessions and VM sentinel sessions.

import fs from "node:fs";
import path from "node:path";

export function defaultUrlForConvo(convoId) {
  return `https://gemini.google.com/u/0/app/${encodeURIComponent(convoId)}`;
}

export function parseConvoIdFromUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    throw new Error("Session URL cannot be empty.");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid session URL: "${trimmed}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Session URL must use http or https: "${trimmed}"`);
  }
  const match = parsed.pathname.match(/\/app\/([A-Za-z0-9-]+)/);
  if (!match) {
    throw new Error(`Could not extract conversation ID from URL path: "${trimmed}"`);
  }
  return { convoId: match[1], url: trimmed };
}

export function registerSessionFile(sessionsDir, { url, mode = "vm" }) {
  const { convoId, url: normalizedUrl } = parseConvoIdFromUrl(url);
  const resolvedMode = mode === "local" ? "local" : "vm";
  fs.mkdirSync(sessionsDir, { recursive: true });
  const filePath = path.join(sessionsDir, `${convoId}.json`);
  const tmpPath = path.join(
    sessionsDir,
    `.${convoId}.${process.pid}.${Date.now()}.tmp`
  );
  const payload =
    JSON.stringify({ convoId, url: normalizedUrl, mode: resolvedMode }, null, 2) +
    "\n";
  fs.writeFileSync(tmpPath, payload, "utf8");
  fs.renameSync(tmpPath, filePath);
  return { convoId, url: normalizedUrl, mode: resolvedMode, filePath };
}

export function normalizeSessionMode(raw, logger, file) {
  if (raw === undefined || raw === null || raw === "") return "local";
  const mode = String(raw).trim().toLowerCase();
  if (mode === "vm" || mode === "local") return mode;
  if (logger) {
    logger.warn("sessions", "Unknown session mode; defaulting to local", {
      file,
      mode: raw,
    });
  }
  return "local";
}

export function loadRegisteredSessions(sessionsDir, logger) {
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
      logger?.warn("sessions", "Failed reading session file", {
        file: entry.name,
        err,
      });
      continue;
    }
    if (!raw.trim() && ageMs < 2000) {
      logger?.debug("sessions", "Skipping newly created empty session file", {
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
          mode: normalizeSessionMode(data.mode, logger, entry.name),
        });
      } else {
        logger?.warn("sessions", "Skipping session file missing convoId", {
          file: entry.name,
        });
      }
    } catch (err) {
      if (ageMs < 2000) {
        logger?.debug("sessions", "Skipping partially written session file", {
          file: entry.name,
        });
        continue;
      }
      logger?.warn("sessions", "Skipping invalid session JSON file", {
        file: entry.name,
        err,
      });
    }
  }
  return sessions;
}
