// Durable local JSON persistence for connector bounce and pendingWake state.
// Enforces schemaVersion envelope, atomic sibling temp+fsync+rename, and
// quarantine on malformed/unsupported files.

import fs from "node:fs";
import path from "node:path";

export const CONNECTOR_STATE_SCHEMA_VERSION = 1;
const MAX_SEEN_SENTINELS_PER_CONVO = 200;

function createEmptyState() {
  return {
    schemaVersion: CONNECTOR_STATE_SCHEMA_VERSION,
    lastConnectorPid: null,
    lastBounceId: null,
    lastBounceAtUtc: null,
    pendingWake: {},
    consecutiveIdleWakes: {},
    wakeBudget: {},
    seenSentinelTurns: {},
  };
}

let tmpSeq = 0;

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.connector-state.tmp-${process.pid}-${++tmpSeq}`);
  const fd = fs.openSync(tmpPath, "w");
  try {
    fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

function quarantineCorruptFile(filePath, reason, logger) {
  const dir = path.dirname(filePath);
  const quarantinePath = path.join(
    dir,
    `.connector-state.corrupt-${Date.now()}.json`
  );
  try {
    if (fs.existsSync(filePath)) {
      fs.renameSync(filePath, quarantinePath);
    }
    logger.warn("state", "Quarantined corrupt connector state file", {
      reason,
      quarantineFile: path.basename(quarantinePath),
    });
  } catch (err) {
    logger.warn("state", "Failed to quarantine corrupt connector state file", {
      reason,
      err,
    });
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function createConnectorStateStore(statePath, logger) {
  let state = loadState();

  function loadState() {
    if (!fs.existsSync(statePath)) {
      return createEmptyState();
    }
    let raw = "";
    try {
      raw = fs.readFileSync(statePath, "utf8");
    } catch (err) {
      logger.warn("state", "Failed reading connector state; starting fresh", {
        file: path.basename(statePath),
        err,
      });
      return createEmptyState();
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      quarantineCorruptFile(statePath, `SyntaxError: ${err.message}`, logger);
      return createEmptyState();
    }

    if (
      !isPlainObject(parsed) ||
      parsed.schemaVersion !== CONNECTOR_STATE_SCHEMA_VERSION
    ) {
      quarantineCorruptFile(
        statePath,
        `Unsupported schemaVersion: ${JSON.stringify(parsed?.schemaVersion)}`,
        logger
      );
      return createEmptyState();
    }

    const pendingWake = isPlainObject(parsed.pendingWake)
      ? { ...parsed.pendingWake }
      : {};
    const consecutiveIdleWakes = isPlainObject(parsed.consecutiveIdleWakes)
      ? { ...parsed.consecutiveIdleWakes }
      : {};
    const wakeBudget = isPlainObject(parsed.wakeBudget)
      ? { ...parsed.wakeBudget }
      : {};
    const seenSentinelTurns = isPlainObject(parsed.seenSentinelTurns)
      ? { ...parsed.seenSentinelTurns }
      : {};

    return {
      schemaVersion: CONNECTOR_STATE_SCHEMA_VERSION,
      lastConnectorPid:
        typeof parsed.lastConnectorPid === "number" ? parsed.lastConnectorPid : null,
      lastBounceId:
        typeof parsed.lastBounceId === "string" ? parsed.lastBounceId : null,
      lastBounceAtUtc:
        typeof parsed.lastBounceAtUtc === "string" ? parsed.lastBounceAtUtc : null,
      pendingWake,
      consecutiveIdleWakes,
      wakeBudget,
      seenSentinelTurns,
    };
  }

  function save() {
    try {
      writeJsonAtomic(statePath, state);
      logger.debug("state", "Persisted connector state", {
        file: path.basename(statePath),
        lastConnectorPid: state.lastConnectorPid,
        pendingCount: Object.keys(state.pendingWake).length,
      });
    } catch (err) {
      logger.error("state", "Failed persisting connector state", {
        file: path.basename(statePath),
        err,
      });
      throw new Error(`Failed persisting connector state to ${statePath}`, {
        cause: err,
      });
    }
  }

  return {
    getState: () => state,
    save,
    getPendingEntries: () => Object.values(state.pendingWake),
    upsertPending(entry) {
      state.pendingWake[entry.convoId] = entry;
    },
    removePending(convoId) {
      delete state.pendingWake[convoId];
    },
    setLastConnectorPid(pid) {
      state.lastConnectorPid = pid;
    },
    recordBounce(bounceId, atUtc = new Date().toISOString()) {
      state.lastBounceId = bounceId;
      state.lastBounceAtUtc = atUtc;
    },
    getConsecutiveIdleWakes(convoId) {
      const n = state.consecutiveIdleWakes[convoId];
      return Number.isInteger(n) && n >= 0 ? n : 0;
    },
    setConsecutiveIdleWakes(convoId, count) {
      if (count <= 0) {
        delete state.consecutiveIdleWakes[convoId];
      } else {
        state.consecutiveIdleWakes[convoId] = count;
      }
    },
    getWakeBudget(convoId) {
      const b = state.wakeBudget[convoId];
      return isPlainObject(b) ? b : null;
    },
    setWakeBudget(convoId, entry) {
      state.wakeBudget[convoId] = entry;
    },
    deleteWakeBudget(convoId) {
      delete state.wakeBudget[convoId];
    },
    hasSeenSentinel(convoId, turnId, nonce) {
      const entry = state.seenSentinelTurns[convoId];
      if (!isPlainObject(entry)) return false;
      const turnIds = Array.isArray(entry.turnIds) ? entry.turnIds : [];
      const nonces = Array.isArray(entry.nonces) ? entry.nonces : [];
      // Prefer server-issued turnId so an accidentally reused nonce on a new turn still fires.
      if (turnId) return turnIds.includes(turnId);
      if (nonce) return nonces.includes(nonce);
      return false;
    },
    recordSeenSentinel(convoId, turnId, nonce, atUtc = new Date().toISOString()) {
      const existing = isPlainObject(state.seenSentinelTurns[convoId])
        ? state.seenSentinelTurns[convoId]
        : { turnIds: [], nonces: [], lastSeenAtUtc: null };
      const turnIds = Array.isArray(existing.turnIds) ? [...existing.turnIds] : [];
      const nonces = Array.isArray(existing.nonces) ? [...existing.nonces] : [];
      if (turnId && !turnIds.includes(turnId)) {
        turnIds.push(turnId);
        if (turnIds.length > MAX_SEEN_SENTINELS_PER_CONVO) {
          turnIds.splice(0, turnIds.length - MAX_SEEN_SENTINELS_PER_CONVO);
        }
      }
      if (nonce && !nonces.includes(nonce)) {
        nonces.push(nonce);
        if (nonces.length > MAX_SEEN_SENTINELS_PER_CONVO) {
          nonces.splice(0, nonces.length - MAX_SEEN_SENTINELS_PER_CONVO);
        }
      }
      state.seenSentinelTurns[convoId] = {
        turnIds,
        nonces,
        lastSeenAtUtc: atUtc,
      };
    },
  };
}
