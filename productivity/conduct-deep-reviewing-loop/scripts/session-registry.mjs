// Shared session registry loader for queue-based local sessions and VM sentinel sessions.

import fs from "node:fs";
import path from "node:path";

export function defaultUrlForConvo(convoId) {
  return `https://gemini.google.com/u/0/app/${encodeURIComponent(convoId)}`;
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
