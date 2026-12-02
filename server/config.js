import dotenv from "dotenv";

dotenv.config();

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseTrustProxy(value) {
  if (value === undefined || value === null || value.trim() === "" || value === "false" || value === "0") {
    return false;
  }
  if (value === "true") {
    return 1;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : false;
}

function parseCorsOrigin(value) {
  if (!value || value.trim() === "") {
    return true;
  }

  const origins = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    return true;
  }

  return origins.length === 1 ? origins[0] : origins;
}

export const config = {
  port: parsePositiveInt(process.env.PORT, 3000),
  corsOrigin: parseCorsOrigin(process.env.CORS_ORIGIN),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY ?? ""),
  reconnectGraceMs: parsePositiveInt(process.env.RECONNECT_GRACE_MS, 60_000),
  roomIdleTtlMs: parsePositiveInt(process.env.ROOM_IDLE_TTL_MS, 30 * 60_000),
  waitingRoomTtlMs: parsePositiveInt(process.env.WAITING_ROOM_TTL_MS, 10 * 60_000),
  abandonedRoomTtlMs: parsePositiveInt(process.env.ABANDONED_ROOM_TTL_MS, 30_000),
  maxRooms: parsePositiveInt(process.env.MAX_ROOMS, 500),
  cleanupIntervalMs: 5_000,
  maxHttpBufferSize: 10_000,
  rateLimits: {
    createGame: { windowMs: 60_000, max: 8, ipMax: 20 },
    joinGame: { windowMs: 60_000, max: 20, ipMax: 40 },
    makeMove: { windowMs: 1_000, max: 8, ipMax: 30 },
    requestRematch: { windowMs: 5_000, max: 6, ipMax: 20 },
    reconnect: { windowMs: 60_000, max: 30, ipMax: 60 },
    leaveGame: { windowMs: 5_000, max: 10, ipMax: 20 }
  }
};
