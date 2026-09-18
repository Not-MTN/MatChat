import { z } from "zod";
import {
  GAME_STATE_VERSION,
  otherSeat,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/**
 * Connect 4 — the SECOND engine, written against the contract tic-tac-toe
 * established, with no change to that contract. That is the whole point of the
 * registry: this file knows about gravity, columns and four-in-a-row, and
 * nothing at all about users, chats, rows in a database or React. The server
 * runs it as the authority; the client runs the same module to paint one disc
 * ahead. One source of rules, two audiences.
 *
 * ── THE BOARD ───────────────────────────────────────────────────────────────
 * 42 cells, row-major with row 0 = the BOTTOM row: `board[row * 7 + column]`,
 * 0 empty, 1 = seat 0, 2 = seat 1. Bottom-up is not a stylistic choice — it is
 * the direction gravity works, so "the lowest empty row in this column" is a
 * scan that starts at zero and the board renders with no flip for either seat
 * (unlike tic-tac-toe, whose board tips toward the viewer: a Connect 4 board
 * has a real floor, and both players are standing on it).
 *
 * ── COLUMN MOVES ────────────────────────────────────────────────────────────
 * A move names a COLUMN, never a cell: the row is gravity's to decide, and a
 * client that claimed to know it would be claiming a fact the server owns. The
 * engine derives the landing row from the authoritative board and returns it in
 * the state; the client's guess is only ever a paint.
 */

export const CONNECT4_COLS = 7;
export const CONNECT4_ROWS = 6;
export const CONNECT4_CELLS = CONNECT4_COLS * CONNECT4_ROWS;

export interface Connect4State extends StateEnvelope {
  /** 42 cells, row-major from the bottom: 0 empty, 1 = seat 0, 2 = seat 1. */
  board: number[];
  /** Seat to move; meaningless once result is set (seatOf answers null). */
  turn: Seat;
  /**
   * Append-only COLUMNS played. Redundant with the board BY DESIGN (the same
   * bargain tic-tac-toe's `moves` makes): `initialState()` + these columns
   * replay to the recorded state byte-for-byte, which is what the verify
   * harness pins and what a future move-scrubber would read — with no
   * game_moves table behind it.
   */
  moves: number[];
}

/** The wire shape of one move. Strict: an unknown key is a rejection, not a shrug. */
export const connect4MoveSchema = z.strictObject({
  column: z.number().int().min(0).max(CONNECT4_COLS - 1),
});

export type Connect4Move = z.infer<typeof connect4MoveSchema>;

/** Cell index of a (row, column) pair — row 0 is the floor. */
export function cellIndex(row: number, column: number): number {
  return row * CONNECT4_COLS + column;
}

/**
 * The row a disc dropped into `column` comes to rest on, or null when the
 * column is full (or is not a column at all).
 *
 * Exported because the board component needs the SAME answer for its optimistic
 * disc and for greying out a full column — a second copy of this scan in the UI
 * is exactly the "rules duplicated in a component" the engine exists to prevent.
 */
export function landingRow(board: readonly number[], column: number): number | null {
  if (!Number.isInteger(column) || column < 0 || column >= CONNECT4_COLS) return null;
  if (!Array.isArray(board) || board.length !== CONNECT4_CELLS) return null;
  for (let row = 0; row < CONNECT4_ROWS; row++) {
    if (board[cellIndex(row, column)] === 0) return row;
  }
  return null;
}

/**
 * The four directions a line of four can run, as (dRow, dColumn): horizontal,
 * vertical, up-to-the-right (/) and down-to-the-right (\). The two diagonals
 * are both here because "detect diagonal wins in both directions" is the whole
 * diagonal requirement — a board that only checked one would be a game that
 * sometimes forgets a win.
 */
const DIRECTIONS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [-1, 1],
];

/**
 * The run through a just-placed disc, when it is four or longer.
 *
 * It walks each direction outward from the placed cell, so a line that starts
 * in the middle of the board is found exactly as often as one against an edge
 * — no scanning of precomputed windows, and no window that can be missed. A run
 * of FIVE (legal on a 7-wide board) is returned whole: every cell in it is part
 * of the winning line, so the board highlights all of them.
 */
function winningLine(
  board: readonly number[],
  row: number,
  column: number,
  mark: number
): number[] | null {
  for (const [dr, dc] of DIRECTIONS) {
    let back = 0;
    while (
      row - dr * (back + 1) >= 0 &&
      row - dr * (back + 1) < CONNECT4_ROWS &&
      column - dc * (back + 1) >= 0 &&
      column - dc * (back + 1) < CONNECT4_COLS &&
      board[cellIndex(row - dr * (back + 1), column - dc * (back + 1))] === mark
    ) {
      back++;
    }
    let forward = 0;
    while (
      row + dr * (forward + 1) >= 0 &&
      row + dr * (forward + 1) < CONNECT4_ROWS &&
      column + dc * (forward + 1) >= 0 &&
      column + dc * (forward + 1) < CONNECT4_COLS &&
      board[cellIndex(row + dr * (forward + 1), column + dc * (forward + 1))] === mark
    ) {
      forward++;
    }
    const length = back + forward + 1;
    if (length >= 4) {
      const cells: number[] = [];
      for (let k = -back; k <= forward; k++) cells.push(cellIndex(row + dr * k, column + dc * k));
      return cells;
    }
  }
  return null;
}

export const connect4: GameEngine<Connect4State, Connect4Move> = {
  kind: "connect4",
  label: "Connect 4",
  icon: "🔴",
  moveSchema: connect4MoveSchema,
  // A full board's state is ~300 bytes; 2 KB is a ceiling nothing legal can
  // reach, so hitting it means a bug or a forged write, and the route refuses
  // it. (Same number as tic-tac-toe, same argument.)
  maxStateBytes: 2048,

  initialState(): Connect4State {
    return {
      v: GAME_STATE_VERSION,
      board: Array<number>(CONNECT4_CELLS).fill(0),
      turn: 0,
      moves: [],
      result: null,
    };
  },

  seatOf(state): Seat | null {
    return state.result ? null : state.turn;
  },

  applyMove(state, move, seat): ApplyResult<Connect4State> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== state.turn) return { ok: false, reason: "not-your-turn" };

    // A malformed row (a hand-written state, a truncated jsonb) must refuse the
    // move rather than spread `undefined` through the board — the envelope's
    // contract says an unreadable state is one nothing legal can be played on.
    // The board, the move list and the format version are checked together:
    // each of the three alone is enough to make the other two meaningless, and
    // a state from a format this build does not speak is rejected rather than
    // misread. (A disc resting on nothing is NOT repaired here — gravity is a
    // rule about where a disc lands, not a promise that every stored board
    // obeys it. Refusing to rewrite history is the point.)
    if (
      state.v !== GAME_STATE_VERSION ||
      !Array.isArray(state.board) ||
      state.board.length !== CONNECT4_CELLS ||
      !Array.isArray(state.moves)
    ) {
      return { ok: false, reason: "invalid-move" };
    }

    const column = move.column;
    const row = landingRow(state.board, column);
    // Null covers both "not a column" and "this column is full" — from the
    // mover's point of view they are the same sentence: it does not go there.
    if (row === null) return { ok: false, reason: "invalid-move" };

    const mark = seat + 1;
    const board = state.board.slice();
    board[cellIndex(row, column)] = mark;
    const moves = [...state.moves, column];

    const line = winningLine(board, row, column, mark);
    const result = line
      ? { winner: seat as Seat | null, reason: "line", line }
      : moves.length >= CONNECT4_CELLS
        ? { winner: null, reason: "full" }
        : null;

    return {
      ok: true,
      state: {
        v: state.v,
        board,
        // The turn still advances on the finishing move; seatOf consults
        // `result` first, so the value is inert — and keeping it honest means a
        // replayed history reads naturally (tic-tac-toe's identical choice).
        turn: otherSeat(seat),
        moves,
        result,
      },
      finished: result !== null,
      winnerSeat: result ? result.winner : null,
      reason: result?.reason,
    };
  },
};
