import crypto from "node:crypto";
import {
  SYMBOLS,
  applyMove,
  createEmptyBoard,
  createInitialScores,
  isValidCellIndex
} from "./gameLogic.js";

const ROOM_ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_ID_LENGTH = 6;

export const GAME_STATUS = Object.freeze({
  WAITING: "waiting",
  PLAYING: "playing",
  PAUSED: "paused",
  FINISHED: "finished",
  ABANDONED: "abandoned"
});

function fail(code, error) {
  return { ok: false, code, error };
}

function randomFromAlphabet(length) {
  const bytes = crypto.randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i += 1) {
    result += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  }
  return result;
}

/**
 * Authoritative in-memory store for every live match.
 *
 * Isolation: each room is a separate object in `this.rooms`. A move looks
 * up one room by ID and never iterates into another room's board.
 *
 * Identity: sockets never choose their symbol or playerId. After create/join
 * the server stores {roomId, symbol, playerId} on the socket session and
 * issues a reconnect token that only that player should possess.
 *
 * Reconnection: the token is an unguessable 32-byte secret. Presenting it
 * restores the same seat. The opponent never receives that token.
 */
export class GameManager {
  constructor(options = {}) {
    this.rooms = new Map();
    this.socketIndex = new Map();
    this.tokenIndex = new Map();
    this.now = options.now ?? (() => Date.now());
    this.reconnectGraceMs = options.reconnectGraceMs ?? 60_000;
    this.roomIdleTtlMs = options.roomIdleTtlMs ?? 30 * 60_000;
    this.waitingRoomTtlMs = options.waitingRoomTtlMs ?? 10 * 60_000;
    this.abandonedRoomTtlMs = options.abandonedRoomTtlMs ?? 30_000;
    this.maxRooms = options.maxRooms ?? 500;
    this.alternateStarter = options.alternateStarter === true;
  }

  generateRoomId() {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const roomId = randomFromAlphabet(ROOM_ID_LENGTH);
      if (!this.rooms.has(roomId)) {
        return roomId;
      }
    }
    return randomFromAlphabet(ROOM_ID_LENGTH + 2);
  }

  createPlayer(socketId, symbol) {
    return {
      playerId: crypto.randomUUID(),
      reconnectToken: crypto.randomBytes(32).toString("hex"),
      socketId,
      symbol,
      connected: true,
      disconnectedAt: null
    };
  }

  bindSocket(socketId, roomId, symbol) {
    this.socketIndex.set(socketId, { roomId, symbol });
  }

  unbindSocket(socketId) {
    this.socketIndex.delete(socketId);
  }

  registerToken(player, roomId) {
    this.tokenIndex.set(player.reconnectToken, {
      roomId,
      symbol: player.symbol,
      playerId: player.playerId
    });
  }

  revokePlayerSecrets(player) {
    if (player?.reconnectToken) {
      this.tokenIndex.delete(player.reconnectToken);
    }
    if (player?.socketId) {
      this.unbindSocket(player.socketId);
    }
  }

  getRoom(roomId) {
    return this.rooms.get(roomId) ?? null;
  }

  findBySocket(socketId) {
    const ref = this.socketIndex.get(socketId);
    if (!ref) {
      return null;
    }
    const room = this.getRoom(ref.roomId);
    if (!room) {
      this.unbindSocket(socketId);
      return null;
    }
    const player = room.players[ref.symbol];
    if (!player || player.socketId !== socketId) {
      this.unbindSocket(socketId);
      return null;
    }
    return { room, symbol: ref.symbol, player };
  }

  touch(room) {
    room.lastActivityAt = this.now();
  }

  emptySeatCount(room) {
    return [SYMBOLS.X, SYMBOLS.O].filter((symbol) => room.players[symbol] === null).length;
  }

  bothPlayersConnected(room) {
    return Boolean(room.players.X?.connected && room.players.O?.connected);
  }

  /**
   * Deadline is disconnectedAt + reconnectGraceMs. The instant the clock
   * reaches that time, the session is expired — cleanup does not have to
   * have run yet. A still-connected seat is not expired (token takeover).
   */
  hasReconnectExpired(player) {
    if (!player || player.connected || player.disconnectedAt == null) {
      return false;
    }
    return this.now() - player.disconnectedAt >= this.reconnectGraceMs;
  }

  /**
   * Shared snapshot. Never includes reconnect tokens or the opponent's
   * playerId. `you` is filled in by toPlayerView() for a specific seat.
   */
  getPublicState(room) {
    return {
      roomId: room.roomId,
      board: room.board.slice(),
      currentPlayer: room.currentPlayer,
      status: room.status,
      winner: room.winner,
      winningCombination: room.winningCombination ? room.winningCombination.slice() : null,
      round: room.round,
      scores: { ...room.scores },
      startingPlayer: room.startingPlayer,
      rematch: { X: room.rematch.X, O: room.rematch.O },
      players: {
        X: {
          present: Boolean(room.players.X),
          connected: Boolean(room.players.X?.connected)
        },
        O: {
          present: Boolean(room.players.O),
          connected: Boolean(room.players.O?.connected)
        }
      },
      abandonReason: room.abandonReason,
      reconnectExpiresAt: this.getReconnectDeadline(room)
    };
  }

  getReconnectDeadline(room) {
    if (room.status !== GAME_STATUS.PAUSED) {
      return null;
    }
    const stamps = [room.players.X, room.players.O]
      .filter((player) => player && !player.connected && player.disconnectedAt)
      .map((player) => player.disconnectedAt);
    if (stamps.length === 0) {
      return null;
    }
    return Math.min(...stamps) + this.reconnectGraceMs;
  }

  toPlayerView(room, symbol) {
    const player = room.players[symbol];
    return {
      game: this.getPublicState(room),
      you: player
        ? { playerId: player.playerId, symbol }
        : null
    };
  }

  toPrivateSession(room, symbol) {
    const player = room.players[symbol];
    return {
      playerId: player.playerId,
      symbol,
      reconnectToken: player.reconnectToken,
      roomId: room.roomId
    };
  }

  createGame(socketId) {
    if (this.rooms.size >= this.maxRooms) {
      return fail("TOO_MANY_ROOMS", "The server is at capacity. Try again shortly.");
    }

    let departed = null;
    const existing = this.findBySocket(socketId);
    if (existing) {
      departed = this.leaveGame(socketId);
    }

    const roomId = this.generateRoomId();
    const player = this.createPlayer(socketId, SYMBOLS.X);
    const now = this.now();

    const room = {
      roomId,
      board: createEmptyBoard(),
      players: { X: player, O: null },
      currentPlayer: SYMBOLS.X,
      startingPlayer: SYMBOLS.X,
      status: GAME_STATUS.WAITING,
      winner: null,
      winningCombination: null,
      round: 1,
      scores: createInitialScores(),
      rematch: { X: false, O: false },
      createdAt: now,
      lastActivityAt: now,
      abandonedAt: null,
      abandonReason: null
    };

    this.rooms.set(roomId, room);
    this.bindSocket(socketId, roomId, SYMBOLS.X);
    this.registerToken(player, roomId);

    return {
      ok: true,
      roomId,
      departed,
      session: this.toPrivateSession(room, SYMBOLS.X),
      ...this.toPlayerView(room, SYMBOLS.X)
    };
  }

  joinGame(socketId, roomId) {
    if (typeof roomId !== "string" || !/^[A-Z0-9]{6,8}$/.test(roomId)) {
      return fail("INVALID_ROOM", "Enter a valid 6-character room code.");
    }

    const room = this.getRoom(roomId);
    if (!room) {
      return fail("ROOM_NOT_FOUND", "This room does not exist or has expired.");
    }

    if (room.status === GAME_STATUS.ABANDONED) {
      return fail("ROOM_EXPIRED", "This match has ended because a player did not reconnect.");
    }

    const alreadyHere = this.findBySocket(socketId);
    if (alreadyHere?.room.roomId === roomId) {
      return {
        ok: true,
        alreadyJoined: true,
        departed: null,
        session: this.toPrivateSession(room, alreadyHere.symbol),
        ...this.toPlayerView(room, alreadyHere.symbol)
      };
    }

    if (room.players.O) {
      return fail("ROOM_FULL", "This game already has two players.");
    }

    if (room.status !== GAME_STATUS.WAITING) {
      return fail("ROOM_UNAVAILABLE", "This room is no longer accepting players.");
    }

    let departed = null;
    if (alreadyHere) {
      departed = this.leaveGame(socketId);
    }

    const player = this.createPlayer(socketId, SYMBOLS.O);
    room.players.O = player;
    room.status = GAME_STATUS.PLAYING;
    this.touch(room);
    this.bindSocket(socketId, roomId, SYMBOLS.O);
    this.registerToken(player, roomId);

    return {
      ok: true,
      started: true,
      departed,
      session: this.toPrivateSession(room, SYMBOLS.O),
      ...this.toPlayerView(room, SYMBOLS.O)
    };
  }

  /**
   * Move validation is entirely server-side:
   * 1. socket must already belong to a room
   * 2. room must still exist and be active
   * 3. it must be this player's turn
   * 4. cell index must be 0–8 and empty
   * The client cannot choose a winner, turn, or official board.
   */
  makeMove(socketId, cellIndex) {
    const seated = this.findBySocket(socketId);
    if (!seated) {
      return fail("UNAUTHORIZED", "You are not seated in a game.");
    }

    const { room, symbol } = seated;

    if (room.status === GAME_STATUS.PAUSED) {
      return fail("GAME_PAUSED", "The game is paused until your opponent reconnects.");
    }

    if (room.status === GAME_STATUS.WAITING) {
      return fail("GAME_NOT_ACTIVE", "Waiting for the second player to join.");
    }

    if (room.status === GAME_STATUS.FINISHED) {
      return fail("GAME_OVER", "The round is over. Request a rematch to play again.");
    }

    if (room.status !== GAME_STATUS.PLAYING) {
      return fail("GAME_NOT_ACTIVE", "This match is not accepting moves.");
    }

    if (!this.bothPlayersConnected(room)) {
      return fail("GAME_PAUSED", "The game is paused until your opponent reconnects.");
    }

    if (room.currentPlayer !== symbol) {
      return fail("NOT_YOUR_TURN", "It is not your turn.");
    }

    if (!isValidCellIndex(cellIndex)) {
      return fail("INVALID_CELL", "Cell index must be an integer from 0 to 8.");
    }

    const applied = applyMove(room.board, cellIndex, symbol);
    if (!applied.ok) {
      return fail(applied.code, applied.error);
    }

    room.board = applied.board;
    room.winner = applied.isDraw ? "draw" : applied.winner;
    room.winningCombination = applied.winningCombination;
    this.touch(room);

    if (applied.isComplete) {
      room.status = GAME_STATUS.FINISHED;
      room.rematch = { X: false, O: false };
      if (applied.isDraw) {
        room.scores.draws += 1;
      } else {
        room.scores[applied.winner] += 1;
      }
    } else {
      room.currentPlayer = symbol === SYMBOLS.X ? SYMBOLS.O : SYMBOLS.X;
    }

    return {
      ok: true,
      completed: applied.isComplete,
      ...this.toPlayerView(room, symbol)
    };
  }

  requestRematch(socketId) {
    const seated = this.findBySocket(socketId);
    if (!seated) {
      return fail("UNAUTHORIZED", "You are not seated in a game.");
    }

    const { room, symbol } = seated;

    if (room.status !== GAME_STATUS.FINISHED) {
      return fail("REMATCH_NOT_ALLOWED", "A rematch can only be requested after the round ends.");
    }

    if (this.emptySeatCount(room) > 0) {
      return fail("REMATCH_NOT_ALLOWED", "Both players must still be in the room.");
    }

    if (!room.players.X.connected || !room.players.O.connected) {
      return fail("GAME_PAUSED", "Both players must be connected to start a rematch.");
    }

    room.rematch[symbol] = true;
    this.touch(room);

    const bothAgreed = room.rematch.X && room.rematch.O;
    if (bothAgreed) {
      this.startNewRound(room);
    }

    return {
      ok: true,
      started: bothAgreed,
      ...this.toPlayerView(room, symbol)
    };
  }

  startNewRound(room) {
    room.board = createEmptyBoard();
    room.winner = null;
    room.winningCombination = null;
    room.rematch = { X: false, O: false };
    room.round += 1;
    room.status = GAME_STATUS.PLAYING;
    room.abandonReason = null;
    if (this.alternateStarter) {
      room.startingPlayer = room.startingPlayer === SYMBOLS.X ? SYMBOLS.O : SYMBOLS.X;
    } else {
      room.startingPlayer = SYMBOLS.X;
    }
    room.currentPlayer = room.startingPlayer;
    this.touch(room);
  }

  leaveGame(socketId) {
    const seated = this.findBySocket(socketId);
    if (!seated) {
      return fail("NOT_IN_ROOM", "You are not in a game.");
    }

    const { room, symbol, player } = seated;
    const roomId = room.roomId;
    this.revokePlayerSecrets(player);
    room.players[symbol] = null;
    room.rematch[symbol] = false;

    const remainingSymbol = symbol === SYMBOLS.X ? SYMBOLS.O : SYMBOLS.X;
    const remaining = room.players[remainingSymbol];

    if (room.status === GAME_STATUS.WAITING || !remaining) {
      this.deleteRoom(roomId);
      return {
        ok: true,
        roomDeleted: true,
        roomId,
        remainingSymbol: null,
        game: null
      };
    }

    room.status = GAME_STATUS.ABANDONED;
    room.abandonedAt = this.now();
    room.abandonReason = `${symbol} left the game.`;
    this.touch(room);

    return {
      ok: true,
      roomDeleted: false,
      roomId,
      remainingSymbol,
      game: this.getPublicState(room)
    };
  }

  handleDisconnect(socketId) {
    const seated = this.findBySocket(socketId);
    if (!seated) {
      return { ok: false, ignored: true };
    }

    const { room, symbol, player } = seated;
    player.connected = false;
    player.disconnectedAt = this.now();
    player.socketId = null;
    this.unbindSocket(socketId);

    if (room.status === GAME_STATUS.PLAYING) {
      room.status = GAME_STATUS.PAUSED;
    }

    this.touch(room);

    return {
      ok: true,
      roomId: room.roomId,
      symbol,
      game: this.getPublicState(room)
    };
  }

  /**
   * Reconnection requires the exact secret issued at create/join time.
   * A random browser that only knows the public room code cannot take
   * over a seated player, even if that player is currently disconnected.
   */
  reconnect(socketId, reconnectToken) {
    if (typeof reconnectToken !== "string" || !/^[a-f0-9]{64}$/.test(reconnectToken)) {
      return fail("INVALID_TOKEN", "Reconnect token is missing or malformed.");
    }

    const ref = this.tokenIndex.get(reconnectToken);
    if (!ref) {
      return fail("INVALID_TOKEN", "This session is no longer valid.");
    }

    const room = this.getRoom(ref.roomId);
    if (!room) {
      this.tokenIndex.delete(reconnectToken);
      return fail("ROOM_NOT_FOUND", "This room does not exist or has expired.");
    }

    const player = room.players[ref.symbol];
    if (!player || player.reconnectToken !== reconnectToken || player.playerId !== ref.playerId) {
      return fail("UNAUTHORIZED", "This session does not match a seated player.");
    }

    if (room.status === GAME_STATUS.ABANDONED) {
      return fail("ROOM_EXPIRED", "This match has ended because a player did not reconnect.");
    }

    if (this.hasReconnectExpired(player)) {
      const roomId = room.roomId;
      const expiry = this.expireDisconnectedPlayers(room);
      return {
        ok: false,
        code: "SESSION_EXPIRED",
        error: "Reconnect session expired.",
        roomId,
        game: expiry.game ?? null
      };
    }

    let departed = null;
    const existing = this.findBySocket(socketId);
    if (existing && existing.room.roomId !== room.roomId) {
      departed = this.leaveGame(socketId);
    }

    const replacedSocketId =
      player.socketId && player.socketId !== socketId ? player.socketId : null;
    if (replacedSocketId) {
      this.unbindSocket(replacedSocketId);
    }

    this.tokenIndex.delete(player.reconnectToken);
    player.reconnectToken = crypto.randomBytes(32).toString("hex");
    this.registerToken(player, room.roomId);

    player.socketId = socketId;
    player.connected = true;
    player.disconnectedAt = null;
    this.bindSocket(socketId, room.roomId, ref.symbol);

    if (room.status === GAME_STATUS.PAUSED && this.bothPlayersConnected(room)) {
      room.status = GAME_STATUS.PLAYING;
    }

    this.touch(room);

    return {
      ok: true,
      departed,
      replacedSocketId,
      session: this.toPrivateSession(room, ref.symbol),
      ...this.toPlayerView(room, ref.symbol)
    };
  }

  deleteRoom(roomId) {
    const room = this.getRoom(roomId);
    if (!room) {
      return false;
    }

    for (const symbol of [SYMBOLS.X, SYMBOLS.O]) {
      this.revokePlayerSecrets(room.players[symbol]);
    }

    this.rooms.delete(roomId);
    return true;
  }

  expireDisconnectedPlayers(room) {
    const now = this.now();
    let changed = false;
    const expiredSymbols = [];

    for (const symbol of [SYMBOLS.X, SYMBOLS.O]) {
      const player = room.players[symbol];
      if (!this.hasReconnectExpired(player)) {
        continue;
      }

      expiredSymbols.push(symbol);
      this.revokePlayerSecrets(player);
      room.players[symbol] = null;
      room.rematch[symbol] = false;
      changed = true;
    }

    if (!changed) {
      return { changed: false, deleted: false, expiredSymbols };
    }

    if (room.status === GAME_STATUS.WAITING || this.emptySeatCount(room) === 2) {
      this.deleteRoom(room.roomId);
      return { changed: true, deleted: true, expiredSymbols, roomId: room.roomId };
    }

    if (room.status === GAME_STATUS.PLAYING || room.status === GAME_STATUS.PAUSED) {
      room.status = GAME_STATUS.ABANDONED;
      room.abandonedAt = now;
      room.abandonReason = `${expiredSymbols.join(" and ")} failed to reconnect in time.`;
    } else if (room.status === GAME_STATUS.FINISHED && this.emptySeatCount(room) > 0) {
      room.status = GAME_STATUS.ABANDONED;
      room.abandonedAt = now;
      room.abandonReason = "A player did not return after the round ended.";
    }

    return {
      changed: true,
      deleted: false,
      expiredSymbols,
      roomId: room.roomId,
      game: this.getPublicState(room)
    };
  }

  shouldDeleteRoom(room) {
    const now = this.now();
    const idleFor = now - room.lastActivityAt;

    if (room.status === GAME_STATUS.WAITING && now - room.createdAt >= this.waitingRoomTtlMs) {
      return true;
    }

    if (room.status === GAME_STATUS.ABANDONED) {
      const abandonedAt = room.abandonedAt ?? room.lastActivityAt;
      return now - abandonedAt >= this.abandonedRoomTtlMs;
    }

    if (room.status === GAME_STATUS.FINISHED && idleFor >= this.roomIdleTtlMs) {
      return true;
    }

    if (idleFor >= this.roomIdleTtlMs * 2) {
      return true;
    }

    return false;
  }

  /**
   * Called on an interval. Expires reconnect grace periods and deletes
   * rooms that would otherwise leak memory after players leave.
   */
  cleanupExpired() {
    const notifications = [];

    for (const room of [...this.rooms.values()]) {
      const expiry = this.expireDisconnectedPlayers(room);
      if (expiry.deleted) {
        notifications.push({ type: "roomDeleted", roomId: expiry.roomId, expiredSymbols: expiry.expiredSymbols });
        continue;
      }
      if (expiry.changed) {
        notifications.push({
          type: "roomAbandoned",
          roomId: expiry.roomId,
          expiredSymbols: expiry.expiredSymbols,
          game: expiry.game
        });
      }

      const current = this.getRoom(room.roomId);
      if (current && this.shouldDeleteRoom(current)) {
        this.deleteRoom(current.roomId);
        notifications.push({ type: "roomDeleted", roomId: current.roomId });
      }
    }

    return notifications;
  }
}
