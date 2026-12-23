// Shared structured logger and state-transition tracer for the watcher CLI.
// - Human diagnostics route strictly to stderr (keeps stdout clean).
// - Optional append-only NDJSON log file with bounded size rotation.
// - Secret-key redaction, error cause/stack preservation, non-blocking sink writes.

import fs from "node:fs";
import path from "node:path";

const LEVEL_RANK = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

const SENSITIVE_KEY_RE =
  /^(token|access.?token|refresh.?token|cookie|authorization|password|secret|api.?key)$/i;

const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MiB

export function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function normalizeLevel(raw) {
  const key = String(raw || "info").trim().toLowerCase();
  if (!(key in LEVEL_RANK)) {
    throw new Error(
      `Invalid log level "${raw}". Expected one of: debug, info, warn, error, silent.`
    );
  }
  return key;
}

export function redactValue(value, depth = 0) {
  if (depth > 4) return "[MAX_DEPTH]";
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      code: value.code,
      cause: value.cause ? redactValue(value.cause, depth + 1) : undefined,
      stack: value.stack,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function isSerializedError(v) {
  return (
    Boolean(v) &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof v.message === "string" &&
    ("stack" in v || "name" in v)
  );
}

function formatFields(fields) {
  if (!fields || typeof fields !== "object") return "";
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (v === null) {
      parts.push(`${k}=null`);
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      parts.push(`${k}=${typeof v === "string" && /\s/.test(v) ? JSON.stringify(v) : v}`);
    } else if (v instanceof Error || isSerializedError(v)) {
      const cause =
        v.cause && typeof v.cause === "object" && "message" in v.cause
          ? v.cause.message
          : v.cause;
      parts.push(`${k}=${JSON.stringify(v.message)}`);
      if (v.code) parts.push(`code=${v.code}`);
      if (cause !== undefined) parts.push(`cause=${JSON.stringify(String(cause))}`);
    } else {
      parts.push(`${k}=${JSON.stringify(v)}`);
    }
  }
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function rotateIfNeeded(filePath, maxBytes) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size >= maxBytes) {
      const backupPath = `${filePath}.1`;
      try {
        fs.rmSync(backupPath, { force: true });
      } catch {
        // Ignore missing backup during rotation.
      }
      fs.renameSync(filePath, backupPath);
    }
  } catch {
    // Missing file or transient stat failure is ignored; telemetry is non-blocking.
  }
}

export function createLogger({
  level = "info",
  logFile = null,
  maxLogBytes = DEFAULT_MAX_LOG_BYTES,
  stream = process.stderr,
} = {}) {
  const activeLevel = normalizeLevel(level);
  const minRank = LEVEL_RANK[activeLevel];
  const resolvedLogFile =
    logFile && String(logFile).trim().toLowerCase() !== "none"
      ? path.resolve(logFile)
      : null;

  if (resolvedLogFile) {
    try {
      fs.mkdirSync(path.dirname(resolvedLogFile), { recursive: true });
    } catch {
      // Telemetry directory failures must never crash the watcher.
    }
  }

  function writeSinkLine(line) {
    if (!resolvedLogFile) return;
    try {
      rotateIfNeeded(resolvedLogFile, maxLogBytes);
      fs.appendFileSync(resolvedLogFile, `${line}\n`, "utf8");
    } catch {
      // Non-blocking telemetry: ignore sink write errors.
    }
  }

  function emit(lvl, scope, msg, fields) {
    const rank = LEVEL_RANK[lvl] ?? LEVEL_RANK.info;
    const now = new Date();
    const safeFields = fields ? redactValue(fields) : undefined;

    // Persist info+ (and debug when debug level is active) to NDJSON sink.
    if (resolvedLogFile && (rank >= LEVEL_RANK.info || rank >= minRank)) {
      const record = {
        ts: now.toISOString(),
        level: lvl,
        scope,
        msg,
        ...(safeFields ? { fields: safeFields } : {}),
      };
      writeSinkLine(JSON.stringify(record));
    }

    if (rank < minRank) return;

    const tag = scope ? `[${scope}] ` : "";
    const levelLabel = lvl.toUpperCase();
    const suffix = formatFields(safeFields);
    const consoleLine = `[${formatLocalTimestamp(now)}] [${levelLabel}] ${tag}${msg}${suffix}`;
    try {
      stream.write(`${consoleLine}\n`);
      if (minRank <= LEVEL_RANK.debug && safeFields?.err?.stack) {
        stream.write(`${safeFields.err.stack}\n`);
      }
    } catch {
      // Ignore broken stderr pipe.
    }
  }

  return {
    level: activeLevel,
    logFile: resolvedLogFile,
    debug: (scope, msg, fields) => emit("debug", scope, msg, fields),
    info: (scope, msg, fields) => emit("info", scope, msg, fields),
    warn: (scope, msg, fields) => emit("warn", scope, msg, fields),
    error: (scope, msg, fields) => emit("error", scope, msg, fields),
    state: (scope, from, to, fields) =>
      emit("info", scope, `STATE ${from} -> ${to}`, fields),
    event: (scope, eventName, fields) =>
      emit("info", scope, eventName, fields),
  };
}

export const defaultLogger = createLogger({ level: "info", logFile: null });
