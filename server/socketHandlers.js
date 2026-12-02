import { RateLimiter } from "./rateLimiter.js";
import { GAME_STATUS } from "./gameManager.js";
import { getClientAddress } from "./clientAddress.js";

function ack(callback, payload) {
  if (typeof callback === "function") {
    callback(payload);
  }
}

function asObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function sanitizeRoomId(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6,8}$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function errorPayload(code, error) {
  return { ok: false, code, error };
}

function gameRoomIds(socket) {
  return [...socket.rooms].filter((roomId) => roomId !== socket.id);
}

/**
 * Wires Socket.IO events to GameManager.
 *
 * GameManager is the logical source of truth. This module keeps Socket.IO
 * room membership in lockstep: a socket is in at most one game room, and
 * leaving a match always calls socket.leave() on the previous id.
 *
 * Reconnect tokens are sent only in acknowledgements to the seated player.
 */
export function registerSocketHandlers(io, gameManager, config) {
  const limiter = new RateLimiter();
  const pruneTimer = setInterval(() => limiter.prune(), 60_000);
  pruneTimer.unref?.();

  function rateLimit(socket, action, limits) {
    const ipKey = `${action}:ip:${getClientAddress(socket, config.trustProxy)}`;
    const socketKey = `${action}:sock:${socket.id}`;
    const ipAllowed = limiter.allow(ipKey, limits.windowMs, limits.ipMax ?? limits.max);
    const socketAllowed = limiter.allow(socketKey, limits.windowMs, limits.max);
    return ipAllowed && socketAllowed;
  }

  function emitToRoom(roomId, event, payload) {
    io.to(roomId).emit(event, payload);
  }

  function notifyRoom(roomId, event, _game, extra = {}) {
    const room = gameManager.getRoom(roomId);
    if (!room) {
      return;
    }

    for (const symbol of ["X", "O"]) {
      const player = room.players[symbol];
      if (!player?.socketId) {
        continue;
      }
      const view = gameManager.toPlayerView(room, symbol);
      io.to(player.socketId).emit(event, {
        ...extra,
        game: view.game,
        you: view.you
      });
    }
  }

  function notifyDeparture(departed) {
    if (!departed?.ok || departed.roomDeleted || !departed.remainingSymbol) {
      return;
    }

    const remaining = gameManager.getRoom(departed.roomId)?.players[departed.remainingSymbol];
    if (!remaining?.socketId) {
      return;
    }

    io.to(remaining.socketId).emit("playerDisconnected", {
      game: departed.game,
      you: { playerId: remaining.playerId, symbol: departed.remainingSymbol },
      reason: departed.game?.abandonReason ?? "Your opponent left the game."
    });
  }

  async function syncSocketToRoom(socket, nextRoomId, departed) {
    if (departed?.roomId) {
      await socket.leave(departed.roomId);
      notifyDeparture(departed);
    }

    const stale = gameRoomIds(socket).filter((roomId) => roomId !== nextRoomId);
    await Promise.all(stale.map((roomId) => socket.leave(roomId)));

    if (nextRoomId && !socket.rooms.has(nextRoomId)) {
      await socket.join(nextRoomId);
    }
  }

  function sendDirected(socket, event, result, extra = {}) {
    socket.emit(event, {
      ok: true,
      game: result.game,
      you: result.you,
      ...extra
    });
  }

  function wrap(socket, handler) {
    return async (payload, callback) => {
      try {
        await handler(payload, callback);
      } catch {
        const response = errorPayload("SERVER_ERROR", "Something went wrong.");
        socket.emit("gameError", response);
        ack(callback, response);
      }
    };
  }

  io.on("connection", (socket) => {
    socket.emit("connectionReady", { socketId: socket.id });

    socket.on(
      "createGame",
      wrap(socket, async (_payload, callback) => {
        if (!rateLimit(socket, "createGame", config.rateLimits.createGame)) {
          const payload = errorPayload("RATE_LIMITED", "Too many rooms created. Please wait a moment.");
          socket.emit("gameError", payload);
          ack(callback, payload);
          return;
        }

        const result = gameManager.createGame(socket.id);
        if (!result.ok) {
          socket.emit("gameError", result);
          ack(callback, result);
          return;
        }

        await syncSocketToRoom(socket, result.roomId, result.departed);
        const payload = {
          ok: true,
          game: result.game,
          you: result.you,
          session: result.session
        };
        socket.emit("gameCreated", payload);
        ack(callback, payload);
      })
    );

    socket.on(
      "joinGame",
      wrap(socket, async (rawPayload, callback) => {
        if (!rateLimit(socket, "joinGame", config.rateLimits.joinGame)) {
          const response = errorPayload("RATE_LIMITED", "Too many join attempts. Please wait a moment.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const payload = asObject(rawPayload);
        const roomId = sanitizeRoomId(payload.roomId);
        if (!roomId) {
          const response = errorPayload("INVALID_ROOM", "Enter a valid 6-character room code.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const result = gameManager.joinGame(socket.id, roomId);
        if (!result.ok) {
          socket.emit("gameError", result);
          ack(callback, result);
          return;
        }

        await syncSocketToRoom(socket, roomId, result.departed);

        const response = {
          ok: true,
          game: result.game,
          you: result.you,
          session: result.session
        };
        ack(callback, response);

        if (result.started) {
          notifyRoom(roomId, "playerJoined", result.game);
          notifyRoom(roomId, "gameStarted", result.game);
        } else {
          sendDirected(socket, "playerJoined", result);
        }
      })
    );

    socket.on(
      "reconnectGame",
      wrap(socket, async (rawPayload, callback) => {
        if (!rateLimit(socket, "reconnect", config.rateLimits.reconnect)) {
          const response = errorPayload("RATE_LIMITED", "Too many reconnect attempts.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const payload = asObject(rawPayload);
        const result = gameManager.reconnect(socket.id, payload.reconnectToken);
        if (!result.ok) {
          if (result.code === "SESSION_EXPIRED" && result.roomId && result.game) {
            notifyRoom(result.roomId, "playerDisconnected", result.game, {
              reason: result.game.abandonReason || "Reconnect session expired."
            });
          }
          socket.emit("gameError", result);
          ack(callback, result);
          return;
        }

        if (result.replacedSocketId && result.replacedSocketId !== socket.id) {
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }

        await syncSocketToRoom(socket, result.session.roomId, result.departed);
        const response = {
          ok: true,
          game: result.game,
          you: result.you,
          session: result.session
        };
        ack(callback, response);
        socket.emit("playerReconnected", response);

        const other = result.you.symbol === "X" ? "O" : "X";
        const room = gameManager.getRoom(result.session.roomId);
        const otherPlayer = room?.players[other];
        if (otherPlayer?.socketId) {
          io.to(otherPlayer.socketId).emit("playerReconnected", {
            ok: true,
            game: result.game,
            you: gameManager.toPlayerView(room, other).you
          });
        }
      })
    );

    socket.on(
      "makeMove",
      wrap(socket, async (rawPayload, callback) => {
        if (!rateLimit(socket, "makeMove", config.rateLimits.makeMove)) {
          const response = errorPayload("RATE_LIMITED", "You are sending moves too quickly.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const payload = asObject(rawPayload);
        const result = gameManager.makeMove(socket.id, payload.cellIndex);
        if (!result.ok) {
          socket.emit("gameError", result);
          ack(callback, result);
          return;
        }

        ack(callback, { ok: true, game: result.game, you: result.you });

        const eventName = result.completed ? "gameOver" : "gameUpdated";
        notifyRoom(result.game.roomId, eventName, result.game);
      })
    );

    socket.on(
      "requestRematch",
      wrap(socket, async (_payload, callback) => {
        if (!rateLimit(socket, "requestRematch", config.rateLimits.requestRematch)) {
          const response = errorPayload("RATE_LIMITED", "Too many rematch requests.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const result = gameManager.requestRematch(socket.id);
        if (!result.ok) {
          socket.emit("gameError", result);
          ack(callback, result);
          return;
        }

        ack(callback, { ok: true, game: result.game, you: result.you, started: result.started });

        const roomId = result.game.roomId;
        if (result.started) {
          notifyRoom(roomId, "rematchStarted", result.game);
        } else {
          notifyRoom(roomId, "rematchRequested", result.game, {
            requestedBy: result.you.symbol
          });
        }
      })
    );

    socket.on(
      "leaveGame",
      wrap(socket, async (_payload, callback) => {
        if (!rateLimit(socket, "leaveGame", config.rateLimits.leaveGame)) {
          const response = errorPayload("RATE_LIMITED", "Too many leave requests.");
          socket.emit("gameError", response);
          ack(callback, response);
          return;
        }

        const seated = gameManager.findBySocket(socket.id);
        const result = gameManager.leaveGame(socket.id);
        if (!result.ok) {
          ack(callback, result);
          return;
        }

        await syncSocketToRoom(socket, null, result);
        ack(callback, { ok: true, roomDeleted: result.roomDeleted });

        if (seated) {
          socket.emit("leftGame", { ok: true, roomId: result.roomId });
        }
      })
    );

    socket.on("disconnect", () => {
      const result = gameManager.handleDisconnect(socket.id);
      if (!result.ok) {
        return;
      }

      const room = gameManager.getRoom(result.roomId);
      if (!room) {
        return;
      }

      const other = result.symbol === "X" ? "O" : "X";
      const otherPlayer = room.players[other];
      if (otherPlayer?.socketId) {
        io.to(otherPlayer.socketId).emit("playerDisconnected", {
          game: result.game,
          you: { playerId: otherPlayer.playerId, symbol: other },
          reason:
            room.status === GAME_STATUS.PAUSED
              ? "Your opponent disconnected. The game is paused."
              : "Your opponent disconnected."
        });
      }
    });
  });

  const cleanupTimer = setInterval(() => {
    const notifications = gameManager.cleanupExpired();
    for (const notice of notifications) {
      if (notice.type === "roomAbandoned" && notice.game) {
        emitToRoom(notice.roomId, "playerDisconnected", {
          game: notice.game,
          reason: notice.game.abandonReason
        });
        emitToRoom(notice.roomId, "gameUpdated", { game: notice.game });
      }
      if (notice.type === "roomDeleted") {
        emitToRoom(notice.roomId, "gameError", {
          ok: false,
          code: "ROOM_EXPIRED",
          error: "This room has expired."
        });
      }
    }
  }, config.cleanupIntervalMs);
  cleanupTimer.unref?.();

  return {
    stop() {
      clearInterval(pruneTimer);
      clearInterval(cleanupTimer);
    }
  };
}
