import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyMove,
  createEmptyBoard,
  evaluateBoard,
  isValidCellIndex
} from "../server/gameLogic.js";

describe("gameLogic", () => {
  it("creates an empty nine-cell board", () => {
    const board = createEmptyBoard();
    assert.equal(board.length, 9);
    assert.ok(board.every((cell) => cell === ""));
  });

  it("accepts valid cell indices and rejects invalid ones", () => {
    assert.equal(isValidCellIndex(0), true);
    assert.equal(isValidCellIndex(8), true);
    assert.equal(isValidCellIndex(-1), false);
    assert.equal(isValidCellIndex(9), false);
    assert.equal(isValidCellIndex(1.5), false);
    assert.equal(isValidCellIndex("2"), false);
  });

  it("applies a valid move", () => {
    const result = applyMove(createEmptyBoard(), 4, "X");
    assert.equal(result.ok, true);
    assert.equal(result.board[4], "X");
    assert.equal(result.isComplete, false);
  });

  it("rejects invalid cell indices", () => {
    const result = applyMove(createEmptyBoard(), 99, "X");
    assert.equal(result.ok, false);
    assert.equal(result.code, "INVALID_CELL");
  });

  it("rejects moves into occupied cells", () => {
    const first = applyMove(createEmptyBoard(), 0, "X");
    const second = applyMove(first.board, 0, "O");
    assert.equal(second.ok, false);
    assert.equal(second.code, "CELL_OCCUPIED");
  });

  it("detects a horizontal win", () => {
    let board = createEmptyBoard();
    board = applyMove(board, 0, "X").board;
    board = applyMove(board, 1, "X").board;
    const result = applyMove(board, 2, "X");
    assert.equal(result.winner, "X");
    assert.deepEqual(result.winningCombination, [0, 1, 2]);
  });

  it("detects a vertical win", () => {
    let board = createEmptyBoard();
    board = applyMove(board, 1, "O").board;
    board = applyMove(board, 4, "O").board;
    const result = applyMove(board, 7, "O");
    assert.equal(result.winner, "O");
    assert.deepEqual(result.winningCombination, [1, 4, 7]);
  });

  it("detects a diagonal win", () => {
    let board = createEmptyBoard();
    board = applyMove(board, 0, "X").board;
    board = applyMove(board, 4, "X").board;
    const result = applyMove(board, 8, "X");
    assert.equal(result.winner, "X");
    assert.deepEqual(result.winningCombination, [0, 4, 8]);
  });

  it("detects the opposite diagonal win", () => {
    let board = createEmptyBoard();
    board = applyMove(board, 2, "O").board;
    board = applyMove(board, 4, "O").board;
    const result = applyMove(board, 6, "O");
    assert.equal(result.winner, "O");
    assert.deepEqual(result.winningCombination, [2, 4, 6]);
  });

  it("detects a draw", () => {
    const board = ["X", "O", "X", "X", "O", "O", "O", "X", "X"];
    const result = evaluateBoard(board);
    assert.equal(result.isDraw, true);
    assert.equal(result.isComplete, true);
    assert.equal(result.winner, null);
  });

  it("detects the remaining horizontal and vertical wins", () => {
    const middleRow = applyMove(["", "", "", "X", "X", "", "", "", ""], 5, "X");
    assert.deepEqual(middleRow.winningCombination, [3, 4, 5]);

    const bottomRow = applyMove(["", "", "", "", "", "", "O", "O", ""], 8, "O");
    assert.deepEqual(bottomRow.winningCombination, [6, 7, 8]);

    const leftCol = applyMove(["X", "", "", "X", "", "", "", "", ""], 6, "X");
    assert.deepEqual(leftCol.winningCombination, [0, 3, 6]);

    const rightCol = applyMove(["", "", "O", "", "", "O", "", "", ""], 8, "O");
    assert.deepEqual(rightCol.winningCombination, [2, 5, 8]);
  });

  it("counts a winning mark on the final cell as a win, not a draw", () => {
    const board = ["X", "O", "X", "O", "X", "O", "O", "O", ""];
    const result = applyMove(board, 8, "X");
    assert.equal(result.ok, true);
    assert.equal(result.winner, "X");
    assert.equal(result.isDraw, false);
    assert.deepEqual(result.winningCombination, [0, 4, 8]);
  });
});
