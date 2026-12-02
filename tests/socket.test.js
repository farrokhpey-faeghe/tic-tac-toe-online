import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { io as ioc } from "socket.io-client";
import { createApp } from "../server/index.js";
import { GAME_STATUS, GameManager } from "../server/gameManager.js";

function emitAck(socket, event, payload = {}, ms = 3000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ ok: false, error: "ack timeout", code: "TIMEOUT" });
    }, ms);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function waitFor(socket, event, ms = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for ${event}`));
    }, ms);

    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }

    socket.once(event, onEvent);
  });
}

function collect(socket, event) {
  const items = [];
  const handler = (payload) => items.push(payload);
  socket.on(event, handler);
  return {
    items,
    stop() {
      socket.off(event, handler);
    }
  };
}

const WIN_SEQUENCE = [
  ["X", 0],
  ["O", 3],
  ["X", 1],
  ["O", 4],
  ["X", 2]
];

const DRAW_SEQUENCE = [
  ["X", 0],
  ["O", 1],
  ["X", 2],
  ["O", 4],
  ["X", 3],
  ["O", 6],
  ["X", 5],
  ["O", 8],
  ["X", 7]
];

describe("socket.io multiplayer integration", () => {
  let runtime;
  let url;

  const testRateLimits = {
    createGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
    joinGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
    makeMove: { windowMs: 1_000, max: 1_000, ipMax: 1_000 },
    requestRematch: { windowMs: 5_000, max: 1_000, ipMax: 1_000 },
    reconnect: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
    leaveGame: { windowMs: 5_000, max: 1_000, ipMax: 1_000 }
  };

  before(async () => {
    runtime = createApp({
      cleanupIntervalMs: 60 * 60_000,
      corsOrigin: true,
      rateLimits: testRateLimits
    });

    await new Promise((resolve) => {
      runtime.httpServer.listen(0, "127.0.0.1", resolve);
    });

    const address = runtime.httpServer.address();
    url = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    runtime.close();
    await new Promise((resolve) => runtime.httpServer.close(() => resolve()));
  });

  function client() {
    return ioc(url, { transports: ["websocket"], forceNew: true, reconnection: false });
  }

  async function connectedClient() {
    const socket = client();
    await waitFor(socket, "connect");
    return socket;
  }

  function closeAll(...sockets) {
    for (const socket of sockets) {
      socket.close();
    }
  }

  function serverGameRooms(socket) {
    const srv = runtime.io.sockets.sockets.get(socket.id);
    return [...(srv?.rooms ?? [])].filter((id) => id !== socket.id);
  }

  async function seatedPair() {
    const playerX = await connectedClient();
    const playerO = await connectedClient();
    const created = await emitAck(playerX, "createGame");
    const joined = await emitAck(playerO, "joinGame", { roomId: created.game.roomId });
    return { playerX, playerO, created, joined, roomId: created.game.roomId };
  }

  async function playSequence(playerX, playerO, moves) {
    let last = null;
    for (const [symbol, cellIndex] of moves) {
      const socket = symbol === "X" ? playerX : playerO;
      last = await emitAck(socket, "makeMove", { cellIndex });
      assert.equal(last.ok, true, last.error);
    }
    return last;
  }

  it("creates a room and returns a valid room id", async () => {
    const playerA = await connectedClient();
    const created = await emitAck(playerA, "createGame");
    assert.equal(created.ok, true);
    assert.match(created.game.roomId, /^[A-Z0-9]{6,8}$/);
    assert.equal(created.you.symbol, "X");
    assert.equal(created.game.status, "waiting");
    closeAll(playerA);
  });

  it("lets player B join as O and start the match", async () => {
    const { playerX, playerO, joined, created } = await seatedPair();
    assert.equal(joined.ok, true);
    assert.equal(joined.you.symbol, "O");
    assert.equal(joined.game.status, "playing");
    assert.notEqual(joined.session.reconnectToken, created.session.reconnectToken);
    closeAll(playerX, playerO);
  });

  it("rejects a third player and unauthorized moves", async () => {
    const { playerX, playerO, roomId } = await seatedPair();
    const spectator = await connectedClient();

    const third = await emitAck(spectator, "joinGame", { roomId });
    assert.equal(third.ok, false);
    assert.equal(third.code, "ROOM_FULL");

    const sneakyMove = await emitAck(spectator, "makeMove", { cellIndex: 0 });
    assert.equal(sneakyMove.ok, false);
    assert.equal(sneakyMove.code, "UNAUTHORIZED");

    const sneakyRematch = await emitAck(spectator, "requestRematch");
    assert.equal(sneakyRematch.ok, false);

    closeAll(playerX, playerO, spectator);
  });

  it("synchronizes a move to both clients in real time", async () => {
    const { playerX, playerO } = await seatedPair();
    const oSawMove = waitFor(playerO, "gameUpdated");
    const moved = await emitAck(playerX, "makeMove", { cellIndex: 4 });
    const oState = await oSawMove;

    assert.equal(moved.game.board[4], "X");
    assert.equal(oState.game.board[4], "X");
    assert.equal(oState.game.currentPlayer, "O");
    assert.deepEqual(moved.game.board, oState.game.board);

    const xSawMove = waitFor(playerX, "gameUpdated");
    const oMoved = await emitAck(playerO, "makeMove", { cellIndex: 0 });
    const xState = await xSawMove;
    assert.equal(oMoved.game.board[0], "O");
    assert.equal(xState.game.board[0], "O");
    assert.deepEqual(oMoved.game.board, xState.game.board);
    closeAll(playerX, playerO);
  });

  it("rejects two consecutive moves by the same player", async () => {
    const { playerX, playerO } = await seatedPair();
    assert.equal((await emitAck(playerX, "makeMove", { cellIndex: 0 })).ok, true);
    const second = await emitAck(playerX, "makeMove", { cellIndex: 1 });
    assert.equal(second.ok, false);
    assert.equal(second.code, "NOT_YOUR_TURN");
    closeAll(playerX, playerO);
  });

  it("rejects a move into an occupied cell", async () => {
    const { playerX, playerO } = await seatedPair();
    await emitAck(playerX, "makeMove", { cellIndex: 0 });
    const occupied = await emitAck(playerO, "makeMove", { cellIndex: 0 });
    assert.equal(occupied.ok, false);
    assert.equal(occupied.code, "CELL_OCCUPIED");
    closeAll(playerX, playerO);
  });

  it("broadcasts the same winner and winning cells to both clients", async () => {
    const { playerX, playerO } = await seatedPair();
    const oSawOver = waitFor(playerO, "gameOver");
    const last = await playSequence(playerX, playerO, WIN_SEQUENCE);
    const oOver = await oSawOver;

    assert.equal(last.game.winner, "X");
    assert.deepEqual(last.game.winningCombination, [0, 1, 2]);
    assert.equal(oOver.game.winner, "X");
    assert.deepEqual(oOver.game.winningCombination, [0, 1, 2]);
    assert.equal(last.game.scores.X, 1);
    closeAll(playerX, playerO);
  });

  it("broadcasts a draw to both clients", async () => {
    const { playerX, playerO } = await seatedPair();
    const oSawOver = waitFor(playerO, "gameOver");
    const last = await playSequence(playerX, playerO, DRAW_SEQUENCE);
    const oOver = await oSawOver;
    assert.equal(last.game.winner, "draw");
    assert.equal(oOver.game.winner, "draw");
    closeAll(playerX, playerO);
  });

  it("keeps two rooms isolated", async () => {
    const a = await connectedClient();
    const b = await connectedClient();
    const c = await connectedClient();
    const d = await connectedClient();

    const room1 = await emitAck(a, "createGame");
    await emitAck(b, "joinGame", { roomId: room1.game.roomId });
    const room2 = await emitAck(c, "createGame");
    await emitAck(d, "joinGame", { roomId: room2.game.roomId });

    const leak = collect(a, "gameUpdated");
    const dSaw = waitFor(d, "gameUpdated");
    await emitAck(c, "makeMove", { cellIndex: 8 });
    await dSaw;
    assert.equal(leak.items.length, 0);
    leak.stop();

    const aBoard = runtime.gameManager.getRoom(room1.game.roomId).board[8];
    const cBoard = runtime.gameManager.getRoom(room2.game.roomId).board[8];
    assert.equal(aBoard, "");
    assert.equal(cBoard, "X");
    closeAll(a, b, c, d);
  });

  it("removes Socket.IO membership when a player switches rooms", async () => {
    const player = await connectedClient();
    const first = await emitAck(player, "createGame");
    const second = await emitAck(player, "createGame");
    const third = await emitAck(player, "createGame");

    assert.deepEqual(serverGameRooms(player), [third.game.roomId]);
    assert.equal(runtime.gameManager.getRoom(first.game.roomId), null);
    assert.equal(runtime.gameManager.getRoom(second.game.roomId), null);

    const opponent = await connectedClient();
    const leak = collect(player, "gameUpdated");
    const other = await emitAck(opponent, "createGame");
    await emitAck(await connectedClient(), "joinGame", { roomId: other.game.roomId });
    assert.equal(leak.items.length, 0);
    leak.stop();
    closeAll(player, opponent);
  });

  it("notifies the remaining player when an opponent switches away", async () => {
    const { playerX, playerO, roomId } = await seatedPair();
    const noticed = waitFor(playerO, "playerDisconnected");
    await emitAck(playerX, "createGame");
    const payload = await noticed;
    assert.equal(payload.game.status, GAME_STATUS.ABANDONED);
    assert.equal(runtime.gameManager.getRoom(roomId).players.X, null);
    closeAll(playerX, playerO);
  });

  it("pauses the match on disconnect and restores it with a valid token", async () => {
    const { playerX, playerO, created } = await seatedPair();
    await emitAck(playerX, "makeMove", { cellIndex: 0 });

    const oSawDisconnect = waitFor(playerO, "playerDisconnected");
    playerX.close();
    const paused = await oSawDisconnect;
    assert.equal(paused.game.status, "paused");

    const pausedMove = await emitAck(playerO, "makeMove", { cellIndex: 1 });
    assert.equal(pausedMove.code, "GAME_PAUSED");

    const playerX2 = await connectedClient();
    const restored = await emitAck(playerX2, "reconnectGame", {
      reconnectToken: created.session.reconnectToken
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.you.symbol, "X");
    assert.equal(restored.game.board[0], "X");
    assert.equal(restored.game.status, "playing");
    assert.notEqual(restored.session.reconnectToken, created.session.reconnectToken);

    const replay = await emitAck(await connectedClient(), "reconnectGame", {
      reconnectToken: created.session.reconnectToken
    });
    assert.equal(replay.ok, false);
    closeAll(playerX2, playerO);
  });

  it("rejects invalid, foreign, and deleted-room reconnect attempts", async () => {
    const { playerX, playerO, created } = await seatedPair();
    const spectator = await connectedClient();

    const fake = await emitAck(spectator, "reconnectGame", { reconnectToken: "ab".repeat(32) });
    assert.equal(fake.code, "INVALID_TOKEN");

    const malformed = await emitAck(spectator, "reconnectGame", { reconnectToken: "short" });
    assert.equal(malformed.ok, false);

    await emitAck(playerX, "leaveGame");
    const afterDelete = await emitAck(playerO, "reconnectGame", {
      reconnectToken: created.session.reconnectToken
    });
    assert.equal(afterDelete.ok, false);
    closeAll(playerX, playerO, spectator);
  });

  it("enforces a single controller per seat when a second socket uses the token", async () => {
    const { playerX, playerO, created } = await seatedPair();
    const hijack = await connectedClient();
    const takeover = await emitAck(hijack, "reconnectGame", {
      reconnectToken: created.session.reconnectToken
    });
    assert.equal(takeover.ok, true);
    assert.equal(takeover.you.symbol, "X");
    if (playerX.connected) {
      await waitFor(playerX, "disconnect");
    }
    assert.equal(playerX.connected, false);

    const fromNew = await emitAck(hijack, "makeMove", { cellIndex: 4 });
    assert.equal(fromNew.ok, true);
    assert.equal(fromNew.game.board[4], "X");
    closeAll(playerX, playerO, hijack);
  });

  it("starts exactly one rematch after both players agree", async () => {
    const { playerX, playerO } = await seatedPair();
    await playSequence(playerX, playerO, WIN_SEQUENCE);

    const first = await emitAck(playerX, "requestRematch");
    assert.equal(first.started, false);
    const duplicate = await emitAck(playerX, "requestRematch");
    assert.equal(duplicate.started, false);
    assert.equal(duplicate.game.round, 1);

    const oSaw = waitFor(playerO, "rematchStarted");
    const second = await emitAck(playerO, "requestRematch");
    const started = await oSaw;
    assert.equal(second.started, true);
    assert.equal(started.game.round, 2);
    assert.deepEqual(started.game.board, ["", "", "", "", "", "", "", "", ""]);
    assert.equal(started.game.scores.X, 1);
    assert.equal(started.game.currentPlayer, "X");
    closeAll(playerX, playerO);
  });

  it("rejects malformed payloads without crashing", async () => {
    const { playerX, playerO } = await seatedPair();
    const nullMove = await emitAck(playerX, "makeMove", null);
    assert.equal(nullMove.ok, false);
    const arrayJoin = await emitAck(playerO, "joinGame", ["ABC123"]);
    assert.equal(arrayJoin.ok, false);
    const stringCell = await emitAck(playerX, "makeMove", { cellIndex: "4" });
    assert.equal(stringCell.ok, false);
    const outOfRange = await emitAck(playerX, "makeMove", { cellIndex: 9 });
    assert.equal(outOfRange.ok, false);
    const fractional = await emitAck(playerX, "makeMove", { cellIndex: 1.5 });
    assert.equal(fractional.ok, false);
    const stillPlaying = await emitAck(playerX, "makeMove", { cellIndex: 0 });
    assert.equal(stillPlaying.ok, true);
    closeAll(playerX, playerO);
  });

  it("broadcasts a vertical win to both clients", async () => {
    const { playerX, playerO } = await seatedPair();
    const oSawOver = waitFor(playerO, "gameOver");
    const last = await playSequence(playerX, playerO, [
      ["X", 0],
      ["O", 1],
      ["X", 3],
      ["O", 2],
      ["X", 6]
    ]);
    const oOver = await oSawOver;
    assert.equal(last.game.winner, "X");
    assert.deepEqual(last.game.winningCombination, [0, 3, 6]);
    assert.deepEqual(oOver.game.winningCombination, [0, 3, 6]);
    closeAll(playerX, playerO);
  });

  it("broadcasts a diagonal win to both clients", async () => {
    const { playerX, playerO } = await seatedPair();
    const oSawOver = waitFor(playerO, "gameOver");
    const last = await playSequence(playerX, playerO, [
      ["X", 0],
      ["O", 1],
      ["X", 4],
      ["O", 2],
      ["X", 8]
    ]);
    const oOver = await oSawOver;
    assert.equal(last.game.winner, "X");
    assert.deepEqual(last.game.winningCombination, [0, 4, 8]);
    assert.equal(oOver.game.winner, "X");
    closeAll(playerX, playerO);
  });

  it("cancels a waiting room and rejects a duplicate leave", async () => {
    const player = await connectedClient();
    const created = await emitAck(player, "createGame");
    const left = await emitAck(player, "leaveGame");
    assert.equal(left.ok, true);
    assert.equal(left.roomDeleted, true);
    assert.equal(runtime.gameManager.getRoom(created.game.roomId), null);
    const again = await emitAck(player, "leaveGame");
    assert.equal(again.ok, false);
    assert.equal(again.code, "NOT_IN_ROOM");
    closeAll(player);
  });

  it("leaves an active match and notifies the opponent", async () => {
    const { playerX, playerO, roomId } = await seatedPair();
    const noticed = waitFor(playerO, "playerDisconnected");
    const left = await emitAck(playerX, "leaveGame");
    const payload = await noticed;
    assert.equal(left.ok, true);
    assert.equal(payload.game.status, GAME_STATUS.ABANDONED);
    assert.equal(runtime.gameManager.getRoom(roomId).players.X, null);
    closeAll(playerX, playerO);
  });

  it("leaves after a finished round and after a reconnection", async () => {
    const { playerX, playerO } = await seatedPair();
    await playSequence(playerX, playerO, WIN_SEQUENCE);
    const afterWin = await emitAck(playerX, "leaveGame");
    assert.equal(afterWin.ok, true);
    closeAll(playerX, playerO);

    const pair = await seatedPair();
    await emitAck(pair.playerX, "makeMove", { cellIndex: 0 });
    pair.playerX.close();
    const restored = await connectedClient();
    const recon = await emitAck(restored, "reconnectGame", {
      reconnectToken: pair.created.session.reconnectToken
    });
    assert.equal(recon.ok, true);
    const left = await emitAck(restored, "leaveGame");
    assert.equal(left.ok, true);
    closeAll(restored, pair.playerO);
  });

  it("lets both players reconnect after a double disconnect", async () => {
    const { playerX, playerO, created, joined } = await seatedPair();
    await emitAck(playerX, "makeMove", { cellIndex: 0 });
    const xToken = created.session.reconnectToken;
    const oToken = joined.session.reconnectToken;
    playerX.close();
    playerO.close();

    const x2 = await connectedClient();
    const o2 = await connectedClient();
    const xRestored = await emitAck(x2, "reconnectGame", { reconnectToken: xToken });
    const oRestored = await emitAck(o2, "reconnectGame", { reconnectToken: oToken });
    assert.equal(xRestored.ok, true);
    assert.equal(oRestored.ok, true);
    assert.equal(oRestored.game.status, "playing");
    assert.equal(oRestored.game.board[0], "X");
    closeAll(x2, o2);
  });
});

describe("socket.io cleanup with a fake clock", () => {
  it("expires disconnected sessions and deletes idle waiting rooms", async () => {
    let now = 1_000;
    const gameManager = new GameManager({
      now: () => now,
      reconnectGraceMs: 50,
      waitingRoomTtlMs: 80,
      abandonedRoomTtlMs: 40
    });
    const runtime = createApp({
      gameManager,
      cleanupIntervalMs: 60 * 60_000,
      corsOrigin: true,
      rateLimits: {
        createGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        joinGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        makeMove: { windowMs: 1_000, max: 1_000, ipMax: 1_000 },
        requestRematch: { windowMs: 5_000, max: 1_000, ipMax: 1_000 },
        reconnect: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        leaveGame: { windowMs: 5_000, max: 1_000, ipMax: 1_000 }
      }
    });

    await new Promise((resolve) => runtime.httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = runtime.httpServer.address();
    const url = `http://127.0.0.1:${port}`;

    const player = ioc(url, { transports: ["websocket"], forceNew: true, reconnection: false });
    await waitFor(player, "connect");
    const created = await emitAck(player, "createGame");
    player.close();

    now += 100;
    const notices = gameManager.cleanupExpired();
    assert.equal(gameManager.getRoom(created.game.roomId), null);
    assert.equal(notices.some((notice) => notice.type === "roomDeleted"), true);

    runtime.close();
    await new Promise((resolve) => runtime.httpServer.close(() => resolve()));
  });

  it("rejects reconnect after the grace period even before cleanup runs", async () => {
    let now = 5_000;
    const gameManager = new GameManager({
      now: () => now,
      reconnectGraceMs: 1_000,
      abandonedRoomTtlMs: 30_000
    });
    const runtime = createApp({
      gameManager,
      cleanupIntervalMs: 60 * 60_000,
      corsOrigin: true,
      rateLimits: {
        createGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        joinGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        makeMove: { windowMs: 1_000, max: 1_000, ipMax: 1_000 },
        requestRematch: { windowMs: 5_000, max: 1_000, ipMax: 1_000 },
        reconnect: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        leaveGame: { windowMs: 5_000, max: 1_000, ipMax: 1_000 }
      }
    });

    await new Promise((resolve) => runtime.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${runtime.httpServer.address().port}`;
    const client = () => ioc(url, { transports: ["websocket"], forceNew: true, reconnection: false });

    const playerX = client();
    const playerO = client();
    await waitFor(playerX, "connect");
    await waitFor(playerO, "connect");
    const created = await emitAck(playerX, "createGame");
    const joined = await emitAck(playerO, "joinGame", { roomId: created.game.roomId });

    const xSawDisconnect = waitFor(playerX, "playerDisconnected");
    playerO.close();
    await xSawDisconnect;

    now += 1_000;
    const playerO2 = client();
    await waitFor(playerO2, "connect");
    const restored = await emitAck(playerO2, "reconnectGame", {
      reconnectToken: joined.session.reconnectToken
    });
    assert.equal(restored.ok, false);
    assert.equal(restored.code, "SESSION_EXPIRED");
    assert.equal(gameManager.getRoom(created.game.roomId).status, GAME_STATUS.ABANDONED);

    playerX.close();
    playerO2.close();
    runtime.close();
    await new Promise((resolve) => runtime.httpServer.close(() => resolve()));
  });
});

describe("complete two-player Socket.IO session", () => {
  it("plays, rematches, isolates a second room, and enforces reconnect expiry", async () => {
    let now = 20_000;
    const gameManager = new GameManager({
      now: () => now,
      reconnectGraceMs: 1_000,
      abandonedRoomTtlMs: 30_000
    });
    const runtime = createApp({
      gameManager,
      cleanupIntervalMs: 60 * 60_000,
      corsOrigin: true,
      rateLimits: {
        createGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        joinGame: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        makeMove: { windowMs: 1_000, max: 1_000, ipMax: 1_000 },
        requestRematch: { windowMs: 5_000, max: 1_000, ipMax: 1_000 },
        reconnect: { windowMs: 60_000, max: 1_000, ipMax: 1_000 },
        leaveGame: { windowMs: 5_000, max: 1_000, ipMax: 1_000 }
      }
    });

    await new Promise((resolve) => runtime.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${runtime.httpServer.address().port}`;
    const client = () => ioc(url, { transports: ["websocket"], forceNew: true, reconnection: false });

    const playerA = client();
    await waitFor(playerA, "connect");
    const created = await emitAck(playerA, "createGame");
    assert.equal(created.you.symbol, "X");

    const playerB = client();
    await waitFor(playerB, "connect");
    const joined = await emitAck(playerB, "joinGame", { roomId: created.game.roomId });
    assert.equal(joined.you.symbol, "O");

    const outsider = client();
    const extra = client();
    await waitFor(outsider, "connect");
    await waitFor(extra, "connect");
    const otherRoom = await emitAck(outsider, "createGame");
    await emitAck(extra, "joinGame", { roomId: otherRoom.game.roomId });
    const leak = collect(playerA, "gameUpdated");
    const extraSaw = waitFor(extra, "gameUpdated");
    await emitAck(outsider, "makeMove", { cellIndex: 8 });
    await extraSaw;
    assert.equal(leak.items.length, 0);
    leak.stop();

    const bSaw = waitFor(playerB, "gameUpdated");
    await emitAck(playerA, "makeMove", { cellIndex: 0 });
    await bSaw;
    const aSaw = waitFor(playerA, "gameUpdated");
    await emitAck(playerB, "makeMove", { cellIndex: 3 });
    await aSaw;
    await emitAck(playerA, "makeMove", { cellIndex: 1 });
    await emitAck(playerB, "makeMove", { cellIndex: 4 });
    const bOver = waitFor(playerB, "gameOver");
    const win = await emitAck(playerA, "makeMove", { cellIndex: 2 });
    const bWin = await bOver;
    assert.equal(win.game.winner, "X");
    assert.equal(bWin.game.winner, "X");

    await emitAck(playerA, "requestRematch");
    const rematch = await emitAck(playerB, "requestRematch");
    assert.equal(rematch.started, true);
    assert.equal(rematch.game.round, 2);
    assert.equal(rematch.game.scores.X, 1);

    const aSawDrop = waitFor(playerA, "playerDisconnected");
    const bToken = rematch.session?.reconnectToken || joined.session.reconnectToken;
    playerB.close();
    const paused = await aSawDrop;
    assert.equal(paused.game.status, "paused");

    const playerB2 = client();
    await waitFor(playerB2, "connect");
    const restored = await emitAck(playerB2, "reconnectGame", { reconnectToken: bToken });
    assert.equal(restored.ok, true);
    assert.equal(restored.you.symbol, "O");
    assert.equal(restored.game.round, 2);
    const freshToken = restored.session.reconnectToken;

    const aSawDrop2 = waitFor(playerA, "playerDisconnected");
    playerB2.close();
    await aSawDrop2;
    now += 1_000;
    const playerB3 = client();
    await waitFor(playerB3, "connect");
    const expired = await emitAck(playerB3, "reconnectGame", { reconnectToken: freshToken });
    assert.equal(expired.ok, false);
    assert.equal(expired.code, "SESSION_EXPIRED");

    playerA.close();
    playerB3.close();
    outsider.close();
    extra.close();
    runtime.close();
    await new Promise((resolve) => runtime.httpServer.close(() => resolve()));
  });
});
