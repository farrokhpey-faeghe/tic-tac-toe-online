import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GAME_STATUS, GameManager } from "../server/gameManager.js";

function createMatch(manager = new GameManager()) {
  const created = manager.createGame("socket-x");
  const joined = manager.joinGame("socket-o", created.roomId);
  return { manager, created, joined, roomId: created.roomId };
}

function play(manager, moves) {
  const sockets = { X: "socket-x", O: "socket-o" };
  let last = null;
  for (const [symbol, index] of moves) {
    last = manager.makeMove(sockets[symbol], index);
  }
  return last;
}

describe("gameManager rooms", () => {
  it("creates separate rooms that do not share board state", () => {
    const manager = new GameManager();
    const a = manager.createGame("a1");
    const b = manager.createGame("b1");
    manager.joinGame("a2", a.roomId);
    manager.joinGame("b2", b.roomId);

    const moveA = manager.makeMove("a1", 0);
    const roomB = manager.getRoom(b.roomId);

    assert.notEqual(a.roomId, b.roomId);
    assert.equal(moveA.game.board[0], "X");
    assert.equal(roomB.board[0], "");
    assert.equal(manager.rooms.size, 2);
  });

  it("joins an existing waiting room as O and starts the match", () => {
    const { joined } = createMatch();
    assert.equal(joined.ok, true);
    assert.equal(joined.you.symbol, "O");
    assert.equal(joined.game.status, GAME_STATUS.PLAYING);
    assert.equal(joined.game.players.X.present, true);
    assert.equal(joined.game.players.O.present, true);
  });

  it("rejects a third player", () => {
    const { manager, roomId } = createMatch();
    const third = manager.joinGame("socket-third", roomId);
    assert.equal(third.ok, false);
    assert.equal(third.code, "ROOM_FULL");
  });

  it("rejects joining a room that does not exist", () => {
    const manager = new GameManager();
    const result = manager.joinGame("socket-o", "ZZZZZZ");
    assert.equal(result.ok, false);
    assert.equal(result.code, "ROOM_NOT_FOUND");
  });

  it("does not leave the current room when joining a full room fails", () => {
    const manager = new GameManager();
    const first = manager.createGame("a1");
    manager.joinGame("a2", first.roomId);
    const second = manager.createGame("b1");
    manager.joinGame("b2", second.roomId);

    const failed = manager.joinGame("a1", second.roomId);
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "ROOM_FULL");
    assert.equal(manager.findBySocket("a1").room.roomId, first.roomId);
    assert.equal(manager.getRoom(first.roomId).status, GAME_STATUS.PLAYING);
  });
});

describe("gameManager moves", () => {
  it("rejects the wrong player's turn", () => {
    const { manager } = createMatch();
    const result = manager.makeMove("socket-o", 0);
    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_YOUR_TURN");
  });

  it("rejects unauthorized sockets", () => {
    const { manager } = createMatch();
    const result = manager.makeMove("stranger", 0);
    assert.equal(result.ok, false);
    assert.equal(result.code, "UNAUTHORIZED");
  });

  it("rejects a second consecutive move by X", () => {
    const { manager } = createMatch();
    assert.equal(manager.makeMove("socket-x", 0).ok, true);
    const second = manager.makeMove("socket-x", 1);
    assert.equal(second.ok, false);
    assert.equal(second.code, "NOT_YOUR_TURN");
  });

  it("rejects occupied cells and invalid indices", () => {
    const { manager } = createMatch();
    manager.makeMove("socket-x", 0);
    const occupied = manager.makeMove("socket-o", 0);
    const invalid = manager.makeMove("socket-o", -3);
    assert.equal(occupied.code, "CELL_OCCUPIED");
    assert.equal(invalid.code, "INVALID_CELL");
  });

  it("records a horizontal win and rejects later moves", () => {
    const { manager } = createMatch();
    const last = play(manager, [
      ["X", 0],
      ["O", 3],
      ["X", 1],
      ["O", 4],
      ["X", 2]
    ]);
    assert.equal(last.game.winner, "X");
    assert.deepEqual(last.game.winningCombination, [0, 1, 2]);
    assert.equal(last.game.scores.X, 1);
    const after = manager.makeMove("socket-o", 8);
    assert.equal(after.ok, false);
    assert.equal(after.code, "GAME_OVER");
  });

  it("records a draw and updates the scoreboard", () => {
    const { manager } = createMatch();
    const last = play(manager, [
      ["X", 0],
      ["O", 1],
      ["X", 2],
      ["O", 4],
      ["X", 3],
      ["O", 6],
      ["X", 5],
      ["O", 8],
      ["X", 7]
    ]);
    assert.equal(last.game.winner, "draw");
    assert.equal(last.game.scores.draws, 1);
    assert.equal(last.game.status, GAME_STATUS.FINISHED);
  });
});

describe("gameManager rematch", () => {
  it("starts a new round only after both players agree and keeps scores", () => {
    const { manager } = createMatch();
    play(manager, [
      ["X", 0],
      ["O", 3],
      ["X", 1],
      ["O", 4],
      ["X", 2]
    ]);

    const first = manager.requestRematch("socket-x");
    assert.equal(first.started, false);
    assert.equal(first.game.rematch.X, true);

    const second = manager.requestRematch("socket-o");
    assert.equal(second.started, true);
    assert.equal(second.game.round, 2);
    assert.deepEqual(second.game.board, ["", "", "", "", "", "", "", "", ""]);
    assert.equal(second.game.scores.X, 1);
    assert.equal(second.game.currentPlayer, "X");
    assert.equal(second.game.status, GAME_STATUS.PLAYING);
  });

  it("does not start a rematch before the round is finished", () => {
    const { manager } = createMatch();
    const result = manager.requestRematch("socket-x");
    assert.equal(result.ok, false);
    assert.equal(result.code, "REMATCH_NOT_ALLOWED");
  });

  it("ignores a duplicate rematch vote from the same player", () => {
    const { manager } = createMatch();
    play(manager, [
      ["X", 0],
      ["O", 3],
      ["X", 1],
      ["O", 4],
      ["X", 2]
    ]);
    manager.requestRematch("socket-x");
    const again = manager.requestRematch("socket-x");
    assert.equal(again.started, false);
    assert.equal(again.game.round, 1);
  });

  it("clears a pending rematch when a player leaves", () => {
    const { manager, roomId } = createMatch();
    play(manager, [
      ["X", 0],
      ["O", 3],
      ["X", 1],
      ["O", 4],
      ["X", 2]
    ]);
    manager.requestRematch("socket-x");
    manager.leaveGame("socket-x");
    const room = manager.getRoom(roomId);
    assert.equal(room.status, GAME_STATUS.ABANDONED);
    assert.equal(room.rematch.X, false);
  });
});

describe("gameManager disconnect and reconnect", () => {
  it("pauses the match on disconnect and restores the same seat on reconnect", () => {
    const { manager, created, roomId } = createMatch();
    manager.makeMove("socket-x", 0);

    const disconnected = manager.handleDisconnect("socket-x");
    assert.equal(disconnected.game.status, GAME_STATUS.PAUSED);
    assert.equal(disconnected.game.players.X.connected, false);

    const pausedMove = manager.makeMove("socket-o", 1);
    assert.equal(pausedMove.code, "GAME_PAUSED");

    const token = created.session.reconnectToken;
    const restored = manager.reconnect("socket-x-new", token);
    assert.equal(restored.ok, true);
    assert.equal(restored.you.symbol, "X");
    assert.equal(restored.you.playerId, created.session.playerId);
    assert.equal(restored.game.status, GAME_STATUS.PLAYING);
    assert.equal(restored.game.board[0], "X");
    assert.equal(manager.getRoom(roomId).players.X.socketId, "socket-x-new");
  });

  it("rejects an unauthorized reconnect token", () => {
    const { manager } = createMatch();
    const result = manager.reconnect("intruder", "a".repeat(64));
    assert.equal(result.ok, false);
    assert.equal(result.code, "INVALID_TOKEN");
  });

  it("does not expose the opponent reconnect token in public state", () => {
    const { joined } = createMatch();
    assert.equal("reconnectToken" in joined.game, false);
    assert.equal(joined.game.players.X.reconnectToken, undefined);
    assert.ok(joined.session.reconnectToken);
  });

  it("rotates the reconnect token and rejects the previous secret", () => {
    const { manager, created } = createMatch();
    const firstToken = created.session.reconnectToken;
    const restored = manager.reconnect("socket-x-new", firstToken);
    assert.equal(restored.ok, true);
    assert.notEqual(restored.session.reconnectToken, firstToken);
    const replay = manager.reconnect("intruder", firstToken);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "INVALID_TOKEN");
  });

  it("revokes the old session after a player switches rooms", () => {
    const manager = new GameManager();
    const first = manager.createGame("socket-x");
    const second = manager.createGame("socket-x");
    assert.notEqual(first.roomId, second.roomId);
    assert.equal(manager.getRoom(first.roomId), null);
    const stale = manager.reconnect("socket-x", first.session.reconnectToken);
    assert.equal(stale.ok, false);
  });
});

describe("gameManager reconnect expiration", () => {
  function pausedMatch(graceMs = 1_000) {
    let now = 10_000;
    const manager = new GameManager({
      now: () => now,
      reconnectGraceMs: graceMs,
      abandonedRoomTtlMs: 60_000
    });
    const created = manager.createGame("socket-x");
    const joined = manager.joinGame("socket-o", created.roomId);
    manager.handleDisconnect("socket-o");
    return {
      manager,
      created,
      joined,
      token: joined.session.reconnectToken,
      setNow(value) {
        now = value;
      },
      advance(ms) {
        now += ms;
      }
    };
  }

  it("reconnects before the deadline", () => {
    const match = pausedMatch(1_000);
    match.advance(999);
    const restored = match.manager.reconnect("socket-o-new", match.token);
    assert.equal(restored.ok, true);
    assert.equal(restored.you.symbol, "O");
    assert.equal(restored.game.status, GAME_STATUS.PLAYING);
  });

  it("rejects reconnect exactly at the deadline", () => {
    const match = pausedMatch(1_000);
    match.advance(1_000);
    const restored = match.manager.reconnect("socket-o-new", match.token);
    assert.equal(restored.ok, false);
    assert.equal(restored.code, "SESSION_EXPIRED");
    assert.equal(match.manager.getRoom(match.created.roomId).status, GAME_STATUS.ABANDONED);
  });

  it("rejects reconnect after the deadline", () => {
    const match = pausedMatch(1_000);
    match.advance(1_001);
    const restored = match.manager.reconnect("socket-o-new", match.token);
    assert.equal(restored.ok, false);
    assert.equal(restored.code, "SESSION_EXPIRED");
  });

  it("rejects reconnect after expiration even if cleanup has not run", () => {
    const match = pausedMatch(1_000);
    match.advance(1_500);
    assert.equal(match.manager.getRoom(match.created.roomId).status, GAME_STATUS.PAUSED);
    const restored = match.manager.reconnect("socket-o-new", match.token);
    assert.equal(restored.ok, false);
    assert.equal(restored.code, "SESSION_EXPIRED");
    assert.notEqual(restored.game?.status, GAME_STATUS.PLAYING);
  });

  it("rejects reconnect after cleanup has expired the seat", () => {
    const match = pausedMatch(1_000);
    match.advance(1_000);
    match.manager.cleanupExpired();
    const restored = match.manager.reconnect("socket-o-new", match.token);
    assert.equal(restored.ok, false);
    assert.ok(["INVALID_TOKEN", "SESSION_EXPIRED", "ROOM_EXPIRED", "UNAUTHORIZED"].includes(restored.code));
  });

  it("rejects reconnect to a deleted room", () => {
    const manager = new GameManager();
    const created = manager.createGame("socket-x");
    const token = created.session.reconnectToken;
    manager.deleteRoom(created.roomId);
    const restored = manager.reconnect("socket-x-new", token);
    assert.equal(restored.ok, false);
    assert.equal(restored.code, "INVALID_TOKEN");
  });

  it("allows a second socket to take over while the original connection is still active", () => {
    const { manager, joined } = createMatch();
    const restored = manager.reconnect("socket-o-new", joined.session.reconnectToken);
    assert.equal(restored.ok, true);
    assert.equal(restored.replacedSocketId, "socket-o");
    assert.equal(manager.findBySocket("socket-o"), null);
    assert.equal(manager.findBySocket("socket-o-new").symbol, "O");
  });
});

describe("gameManager cleanup", () => {
  it("abandons a paused match after the reconnect grace period", () => {
    let now = 1_000;
    const manager = new GameManager({
      now: () => now,
      reconnectGraceMs: 500,
      abandonedRoomTtlMs: 10_000
    });
    const created = manager.createGame("socket-x");
    manager.joinGame("socket-o", created.roomId);
    manager.handleDisconnect("socket-x");

    now += 499;
    let notices = manager.cleanupExpired();
    assert.equal(manager.getRoom(created.roomId).status, GAME_STATUS.PAUSED);
    assert.equal(notices.length, 0);

    now += 2;
    notices = manager.cleanupExpired();
    const room = manager.getRoom(created.roomId);
    assert.equal(room.status, GAME_STATUS.ABANDONED);
    assert.equal(notices.some((notice) => notice.type === "roomAbandoned"), true);
  });

  it("deletes waiting rooms after their TTL", () => {
    let now = 1_000;
    const manager = new GameManager({
      now: () => now,
      waitingRoomTtlMs: 200
    });
    const created = manager.createGame("socket-x");
    now += 201;
    const notices = manager.cleanupExpired();
    assert.equal(manager.getRoom(created.roomId), null);
    assert.equal(notices.some((notice) => notice.type === "roomDeleted"), true);
  });
});
