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
 * Tic-Tac-Toe — the first engine, and the reference every later kind is read
 * against. It is deliberately the whole feature in miniature: a strict move
 * schema, a pure applyMove that decides legality and produces the successor in
 * one call, result-in-state, and no knowledge of users, chats, databases or
 * clocks. The server runs it as the authority; the client runs the same module
 * for instant feedback — one source of rules, two audiences.
 */

/** Nine cells, row-major: 0 empty, 1 = seat 0, 2 = seat 1. */
export interface TicTacToeState extends StateEnvelope {
  board: number[];
  /** Seat to move; meaningless once result is set (seatOf answers null). */
  turn: Seat;
  /**
   * Append-only cell indices. Redundant with the board BY DESIGN: replaying
   * `moves` over `initialState()` must reproduce the state byte-for-byte, which
   * is what makes the verify harness's determinism check possible and gives a
   * future move-scrubber its data without a game_moves table.
   */
  moves: number[];
}

/** The wire shape of one move. Strict: an unknown key is a rejection, not a shrug. */
export const ticTacToeMoveSchema = z.strictObject({
  cell: z.number().int().min(0).max(8),
});

export type TicTacToeMove = z.infer<typeof ticTacToeMoveSchema>;

/** The eight winning triples, as cell indices. */
const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // columns
  [0, 4, 8], [2, 4, 6],            // diagonals
];

function winningLine(board: readonly number[], mark: number): number[] | null {
  for (const line of LINES) {
    if (board[line[0]] === mark && board[line[1]] === mark && board[line[2]] === mark) {
      return [...line];
    }
  }
  return null;
}

export const ticTacToe: GameEngine<TicTacToeState, TicTacToeMove> = {
  kind: "tictactoe",
  label: "Tic-Tac-Toe",
  icon: "⭕",
  moveSchema: ticTacToeMoveSchema,
  // A finished state is ~150 bytes; 2 KB is a ceiling nothing legal can reach,
  // so hitting it means a bug or a forged write, and the route refuses it.
  maxStateBytes: 2048,

  initialState(): TicTacToeState {
    return {
      v: GAME_STATE_VERSION,
      board: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      turn: 0,
      moves: [],
      result: null,
    };
  },

  seatOf(state): Seat | null {
    return state.result ? null : state.turn;
  },

  applyMove(state, move, seat): ApplyResult<TicTacToeState> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== state.turn) return { ok: false, reason: "not-your-turn" };

    // A state this engine cannot READ must refuse the move, never throw.
    // `games.state` is jsonb: the column guarantees an object, and nothing
    // guarantees nine cells in it. A truncated row, a hand-edited row or a
    // forged write is loadable, and an engine that spread `undefined` through
    // the board (or iterated a non-array `moves`) would answer that with a 500
    // instead of with the one sentence a mover can act on. The version check is
    // the other half: `v` is the format's promise, and a state from a format
    // this build does not speak is rejected rather than misread.
    if (
      state.v !== GAME_STATE_VERSION ||
      !Array.isArray(state.board) ||
      state.board.length !== 9 ||
      !Array.isArray(state.moves)
    ) {
      return { ok: false, reason: "invalid-move" };
    }

    const { cell } = move;
    if (!Number.isInteger(cell) || cell < 0 || cell > 8) {
      return { ok: false, reason: "invalid-move" };
    }
    if (state.board[cell] !== 0) return { ok: false, reason: "invalid-move" };

    const mark = seat + 1;
    const board = state.board.slice();
    board[cell] = mark;
    const moves = [...state.moves, cell];

    const line = winningLine(board, mark);
    const result = line
      ? { winner: seat as Seat | null, reason: "line", line }
      : moves.length === 9
        ? { winner: null, reason: "full" }
        : null;

    return {
      ok: true,
      state: {
        v: state.v,
        board,
        // The turn still advances on the finishing move; seatOf consults
        // `result` first, so the value is inert — and keeping it honest means
        // a replayed history reads naturally.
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
