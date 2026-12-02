/**
 * Pure Tic-Tac-Toe rules. No networking, no rooms, no players.
 * Both the live server and the unit tests import this module so the
 * win/draw behavior cannot drift from what the multiplayer layer uses.
 */

export const WINNING_COMBINATIONS = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6]
];

export const SYMBOLS = Object.freeze({ X: "X", O: "O" });

export function createEmptyBoard() {
  return ["", "", "", "", "", "", "", "", ""];
}

export function isValidCellIndex(index) {
  return Number.isInteger(index) && index >= 0 && index <= 8;
}

export function isValidSymbol(symbol) {
  return symbol === SYMBOLS.X || symbol === SYMBOLS.O;
}

export function opponentOf(symbol) {
  if (symbol === SYMBOLS.X) {
    return SYMBOLS.O;
  }
  if (symbol === SYMBOLS.O) {
    return SYMBOLS.X;
  }
  return null;
}

/**
 * Returns the winner, the three winning indices, draw, and whether
 * the match is over. The board is never mutated.
 */
export function evaluateBoard(board) {
  if (!Array.isArray(board) || board.length !== 9) {
    throw new TypeError("Board must be an array of 9 cells.");
  }

  for (const combination of WINNING_COMBINATIONS) {
    const [a, b, c] = combination;
    const symbol = board[a];
    if (symbol && symbol === board[b] && symbol === board[c]) {
      return {
        winner: symbol,
        winningCombination: combination.slice(),
        isDraw: false,
        isComplete: true
      };
    }
  }

  const isDraw = board.every((cell) => cell === SYMBOLS.X || cell === SYMBOLS.O);
  return {
    winner: null,
    winningCombination: null,
    isDraw,
    isComplete: isDraw
  };
}

/**
 * Applies a mark to a copy of the board after validating the cell.
 * Turn order is enforced by GameManager, not here.
 */
export function applyMove(board, index, symbol) {
  if (!isValidSymbol(symbol)) {
    return { ok: false, error: "Invalid symbol.", code: "INVALID_SYMBOL" };
  }

  if (!isValidCellIndex(index)) {
    return { ok: false, error: "Cell index must be an integer from 0 to 8.", code: "INVALID_CELL" };
  }

  if (!Array.isArray(board) || board.length !== 9) {
    return { ok: false, error: "Board is invalid.", code: "INVALID_BOARD" };
  }

  if (board[index] !== "") {
    return { ok: false, error: "That cell is already occupied.", code: "CELL_OCCUPIED" };
  }

  const nextBoard = board.slice();
  nextBoard[index] = symbol;
  const result = evaluateBoard(nextBoard);

  return {
    ok: true,
    board: nextBoard,
    ...result
  };
}

export function createInitialScores() {
  return { X: 0, O: 0, draws: 0 };
}

export function nextStartingPlayer(currentStarter) {
  return opponentOf(currentStarter) ?? SYMBOLS.X;
}
