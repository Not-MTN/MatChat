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
 * Chess — the fifth engine, and the first one whose rules are a body of law
 * rather than a shape: piece movement, castling rights, en passant, promotion,
 * check, mate, stalemate, and three automatic draws. It is still exactly the
 * contract the other kinds follow — a strict move schema, one pure `applyMove`
 * that decides legality and produces the successor, result-in-state, no
 * knowledge of users, chats, databases or clocks.
 *
 * ── SEATS ARE COLOURS ───────────────────────────────────────────────────────
 * Seat 0 plays White and moves first (the contract's rule: seat 0 always
 * starts, and a rematch swaps the seats, so the first-move advantage
 * alternates). Seat 1 plays Black. Engines never see a user id; the route
 * translates.
 *
 * ── THE STATE IS THE POSITION PLUS ITS OWN HISTORY ──────────────────────────
 * `board` is the position; `moves` is the append-only list that produced it.
 * Replaying `moves` over `initialState()` reproduces the state byte-for-byte
 * (the property §54 pins for every engine, and what a future move-scrubber
 * would read). `keys` holds position hashes since the last irreversible move —
 * the only window in which a repetition can exist — which is what keeps
 * threefold detection O(1) instead of a replay of the whole game on every move.
 *
 * ── NO CLAIM UI, SO NO CLAIMABLE RULES ──────────────────────────────────────
 * FIDE lets a player CLAIM a draw at 50 moves and at threefold repetition. A
 * chat card has no place to put a claim, so both are applied AUTOMATICALLY —
 * the same way chess.com's default does — and the reason is recorded in the
 * result ("fifty", "repetition", "material"). The alternative, a game that
 * could only end by mate or resignation, would let a losing player stall a
 * drawn endgame forever, which in a turn-based chat is a way of never losing.
 */

/** 8×8. Square index 0 is a8 and 63 is h1 — row 0 is the TOP of the board. */
export const CHESS_SQUARES = 64;

/* ── Piece codes ─────────────────────────────────────────────────────────────
   Numbers rather than letters because the state is jsonb and 64 numbers
   serialize in ~130 bytes where 64 two-character strings need ~260.
   0 = empty; 1–6 are White (seat 0); 7–12 are Black (seat 1); the type is
   `code` for White and `code - 6` for Black, so one arithmetic covers both. */

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

const WHITE_OFFSET = 0;
const BLACK_OFFSET = 6;

/** Castling rights, as a bitmask: king-side first, White's in the low bits. */
export const CASTLE_WHITE_KING = 1;
export const CASTLE_WHITE_QUEEN = 2;
export const CASTLE_BLACK_KING = 4;
export const CASTLE_BLACK_QUEEN = 8;

/* Named squares the castling rules are written against (row 0 is rank 8). */
const A8 = 0;
const E8 = 4;
const G8 = 6;
const H8 = 7;
const C8 = 2;
const D8 = 3;
const B8 = 1;
const F8 = 5;
const A1 = 56;
const B1 = 57;
const C1 = 58;
const D1 = 59;
const E1 = 60;
const F1 = 61;
const G1 = 62;
const H1 = 63;

/** The FEN order, as piece codes row by row from rank 8 down to rank 1. */
const OPENING: readonly number[] = [
  10, 8, 9, 11, 12, 9, 8, 10, // r n b q k b n r
  7, 7, 7, 7, 7, 7, 7, 7, //   p p p p p p p p
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  1, 1, 1, 1, 1, 1, 1, 1, //   P P P P P P P P
  4, 2, 3, 5, 6, 3, 2, 4, //   R N B Q K B N R
];

/* ── Small geometry ──────────────────────────────────────────────────────── */

const fileOf = (square: number): number => square & 7;
const rowOf = (square: number): number => square >> 3;
const at = (file: number, row: number): number => row * 8 + file;

const FILES = "abcdefgh" as const;

/** "e4" — the canonical name of a square, used by SAN and by the board's aria. */
export function squareName(square: number): string {
  return `${FILES[fileOf(square)]}${8 - rowOf(square)}`;
}

const KNIGHT_DELTAS: readonly (readonly [number, number])[] = [
  [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],
];
const KING_DELTAS: readonly (readonly [number, number])[] = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
];
const DIAGONALS: readonly (readonly [number, number])[] = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
const ORTHOGONALS: readonly (readonly [number, number])[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** One step in a direction, or null off the edge — the only wrap guard needed. */
function shift(square: number, dFile: number, dRow: number): number | null {
  const file = fileOf(square) + dFile;
  const row = rowOf(square) + dRow;
  if (file < 0 || file > 7 || row < 0 || row > 7) return null;
  return at(file, row);
}

/** A piece's seat, or null for an empty square. */
export function pieceColor(piece: number): Seat | null {
  if (piece === EMPTY) return null;
  return piece <= KING ? 0 : 1;
}

/** A piece's type (1–6), colour-independent. */
export function pieceType(piece: number): number {
  if (piece === EMPTY) return EMPTY;
  return piece <= KING ? piece : piece - BLACK_OFFSET;
}

/** The code for a type worn by a seat: `pieceCode(KNIGHT, 1)` is a black knight. */
export function pieceCode(type: number, seat: Seat): number {
  return type + (seat === 0 ? WHITE_OFFSET : BLACK_OFFSET);
}

/** Promotion choices, strongest first — the order the picker offers them in. */
export const PROMOTIONS: readonly { type: number; letter: string; glyph: string }[] = [
  { type: QUEEN, letter: "q", glyph: "♛" },
  { type: ROOK, letter: "r", glyph: "♜" },
  { type: BISHOP, letter: "b", glyph: "♝" },
  { type: KNIGHT, letter: "n", glyph: "♞" },
];

/* ── The state ───────────────────────────────────────────────────────────── */

export interface ChessState extends StateEnvelope {
  /** 64 piece codes, index 0 = a8 … 63 = h1. */
  board: number[];
  /** Seat to move. Seat 0 is White. */
  turn: Seat;
  /** Castling rights bitmask (see the CASTLE_* constants). */
  castling: number;
  /** The square a double pawn push can be captured on, else null. */
  ep: number | null;
  /** Plies since the last pawn move or capture — the 50-move clock. */
  halfmove: number;
  /**
   * Append-only move list in coordinate form ("e2e4", "e7e8q", "e1g1" for a
   * castle). Redundant with the board BY DESIGN: it is what makes the state
   * replayable, and what a move-scrubber or an export-to-PGN would read.
   */
  moves: string[];
  /** The same moves in algebraic notation — display only, derived at play time. */
  san: string[];
  /**
   * Position hashes since the last irreversible move, oldest first, including
   * the position that opened the run. A repetition can only be completed inside
   * one such run (a pawn move or a capture can never be undone), so this array
   * — bounded by the 50-move clock at 100 entries — is the whole of the
   * repetition record, and counting three is a filter instead of a replay.
   */
  keys: string[];
}

/** The wire shape of ONE move. Strict: an unknown key is a rejection. */
export const chessMoveSchema = z.strictObject({
  from: z.number().int().min(0).max(CHESS_SQUARES - 1),
  to: z.number().int().min(0).max(CHESS_SQUARES - 1),
  /** Required exactly when the move promotes; refused otherwise. */
  promotion: z.enum(["q", "r", "b", "n"]).optional(),
});

export type ChessMove = z.infer<typeof chessMoveSchema>;

/* ── Attack detection ────────────────────────────────────────────────────── */

/**
 * Is `square` attacked by `by`? The one primitive every rule that mentions
 * check is written on: legality (a move that leaves your king attacked never
 * happened), castling (not through, not out of, not into), mate and stalemate.
 * It reads the board directly rather than generating the opponent's moves —
 * the same answer for a fraction of the work.
 */
export function isAttacked(board: readonly number[], square: number, by: Seat): boolean {
  const pawn = pieceCode(PAWN, by);
  // A pawn attacks one row AHEAD of itself, so its attackers sit one row
  // BEHIND the square from the victim's point of view.
  const pawnRow = by === 0 ? 1 : -1;
  for (const dFile of [-1, 1]) {
    const file = fileOf(square) + dFile;
    const row = rowOf(square) + pawnRow;
    if (file >= 0 && file <= 7 && row >= 0 && row <= 7 && board[at(file, row)] === pawn) return true;
  }

  const knight = pieceCode(KNIGHT, by);
  for (const [dFile, dRow] of KNIGHT_DELTAS) {
    const s = shift(square, dFile, dRow);
    if (s !== null && board[s] === knight) return true;
  }

  const king = pieceCode(KING, by);
  for (const [dFile, dRow] of KING_DELTAS) {
    const s = shift(square, dFile, dRow);
    if (s !== null && board[s] === king) return true;
  }

  const bishop = pieceCode(BISHOP, by);
  const queen = pieceCode(QUEEN, by);
  for (const [dFile, dRow] of DIAGONALS) {
    let s = shift(square, dFile, dRow);
    while (s !== null) {
      const piece = board[s];
      if (piece !== EMPTY) {
        if (piece === bishop || piece === queen) return true;
        break;
      }
      s = shift(s, dFile, dRow);
    }
  }

  const rook = pieceCode(ROOK, by);
  for (const [dFile, dRow] of ORTHOGONALS) {
    let s = shift(square, dFile, dRow);
    while (s !== null) {
      const piece = board[s];
      if (piece !== EMPTY) {
        if (piece === rook || piece === queen) return true;
        break;
      }
      s = shift(s, dFile, dRow);
    }
  }

  return false;
}

/** The square a seat's king stands on, or null if it is off the board (corrupt state). */
export function kingSquare(board: readonly number[], seat: Seat): number | null {
  const king = pieceCode(KING, seat);
  for (let i = 0; i < CHESS_SQUARES; i++) if (board[i] === king) return i;
  return null;
}

/** Is `seat` in check? */
export function inCheck(board: readonly number[], seat: Seat): boolean {
  const king = kingSquare(board, seat);
  return king === null ? false : isAttacked(board, king, otherSeat(seat));
}

/* ── Move generation ─────────────────────────────────────────────────────── */

/** An internal move: squares plus the promotion type, when there is one. */
interface Raw {
  from: number;
  to: number;
  promo?: number;
}

/**
 * Every move `side` can make that the piece-movement rules allow, ignoring
 * whether it leaves their own king attacked. Castling is included here (its
 * through-check conditions are movement rules too); the legality filter below
 * is what removes a move that would expose the king.
 */
function pseudoMoves(
  board: readonly number[],
  side: Seat,
  ep: number | null,
  castling: number
): Raw[] {
  const out: Raw[] = [];
  const dRow = side === 0 ? -1 : 1;
  const startRow = side === 0 ? 6 : 1;
  const promoRow = side === 0 ? 0 : 7;

  const push = (from: number, to: number) => {
    if (rowOf(to) === promoRow && pieceType(board[from]) === PAWN) {
      for (const p of PROMOTIONS) out.push({ from, to, promo: pieceCode(p.type, side) });
      return;
    }
    out.push({ from, to });
  };

  for (let from = 0; from < CHESS_SQUARES; from++) {
    const piece = board[from];
    if (piece === EMPTY || pieceColor(piece) !== side) continue;

    switch (pieceType(piece)) {
      case PAWN: {
        const one = shift(from, 0, dRow);
        if (one !== null && board[one] === EMPTY) {
          push(from, one);
          if (rowOf(from) === startRow) {
            const two = shift(one, 0, dRow);
            if (two !== null && board[two] === EMPTY) out.push({ from, to: two });
          }
        }
        for (const dFile of [-1, 1]) {
          const to = shift(from, dFile, dRow);
          if (to === null) continue;
          const occupant = board[to];
          if (occupant !== EMPTY && pieceColor(occupant) !== side) push(from, to);
          else if (occupant === EMPTY && ep !== null && to === ep) out.push({ from, to });
        }
        break;
      }
      case KNIGHT: {
        for (const [df, dr] of KNIGHT_DELTAS) {
          const to = shift(from, df, dr);
          if (to !== null && pieceColor(board[to]) !== side) out.push({ from, to });
        }
        break;
      }
      case KING: {
        for (const [df, dr] of KING_DELTAS) {
          const to = shift(from, df, dr);
          if (to !== null && pieceColor(board[to]) !== side) out.push({ from, to });
        }
        break;
      }
      default: {
        const rays =
          pieceType(piece) === BISHOP
            ? DIAGONALS
            : pieceType(piece) === ROOK
              ? ORTHOGONALS
              : [...DIAGONALS, ...ORTHOGONALS];
        for (const [df, dr] of rays) {
          let to = shift(from, df, dr);
          while (to !== null) {
            const occupant = board[to];
            if (occupant === EMPTY) out.push({ from, to });
            else {
              if (pieceColor(occupant) !== side) out.push({ from, to });
              break;
            }
            to = shift(to, df, dr);
          }
        }
      }
    }
  }

  // Castling: rights, an empty path, a rook still home, and never out of,
  // through or into check. The king's two-step is the move; the rook rides
  // along when it is applied.
  const foe = otherSeat(side);
  if (side === 0) {
    if (
      (castling & CASTLE_WHITE_KING) !== 0 &&
      board[E1] === pieceCode(KING, 0) && board[H1] === pieceCode(ROOK, 0) &&
      board[F1] === EMPTY && board[G1] === EMPTY &&
      !isAttacked(board, E1, foe) && !isAttacked(board, F1, foe) && !isAttacked(board, G1, foe)
    ) {
      out.push({ from: E1, to: G1 });
    }
    if (
      (castling & CASTLE_WHITE_QUEEN) !== 0 &&
      board[E1] === pieceCode(KING, 0) && board[A1] === pieceCode(ROOK, 0) &&
      board[B1] === EMPTY && board[C1] === EMPTY && board[D1] === EMPTY &&
      !isAttacked(board, E1, foe) && !isAttacked(board, D1, foe) && !isAttacked(board, C1, foe)
    ) {
      out.push({ from: E1, to: C1 });
    }
  } else {
    if (
      (castling & CASTLE_BLACK_KING) !== 0 &&
      board[E8] === pieceCode(KING, 1) && board[H8] === pieceCode(ROOK, 1) &&
      board[F8] === EMPTY && board[G8] === EMPTY &&
      !isAttacked(board, E8, foe) && !isAttacked(board, F8, foe) && !isAttacked(board, G8, foe)
    ) {
      out.push({ from: E8, to: G8 });
    }
    if (
      (castling & CASTLE_BLACK_QUEEN) !== 0 &&
      board[E8] === pieceCode(KING, 1) && board[A8] === pieceCode(ROOK, 1) &&
      board[B8] === EMPTY && board[C8] === EMPTY && board[D8] === EMPTY &&
      !isAttacked(board, E8, foe) && !isAttacked(board, D8, foe) && !isAttacked(board, C8, foe)
    ) {
      out.push({ from: E8, to: C8 });
    }
  }

  return out;
}

/**
 * The mechanics of one move on a board: what lands where, which rights die,
 * whether an en-passant capture happened, whether the rook rode along. Pure —
 * it never touches a state envelope.
 */
function playRaw(
  board: readonly number[],
  move: Raw,
  side: Seat,
  ep: number | null,
  castling: number
): { board: number[]; castling: number; ep: number | null; irreversible: boolean } {
  const next = board.slice();
  const piece = next[move.from];
  const type = pieceType(piece);
  let irreversible = type === PAWN || next[move.to] !== EMPTY;

  // En passant: the captured pawn is beside the destination, not on it.
  if (type === PAWN && ep !== null && move.to === ep && next[move.to] === EMPTY) {
    const capturedSquare = side === 0 ? move.to + 8 : move.to - 8;
    next[capturedSquare] = EMPTY;
    irreversible = true;
  }

  next[move.to] = move.promo ?? piece;
  next[move.from] = EMPTY;

  // A castle moves the rook too — recognised by the king's two-file step.
  if (type === KING && Math.abs(fileOf(move.to) - fileOf(move.from)) === 2) {
    if (move.to === G1) { next[H1] = EMPTY; next[F1] = pieceCode(ROOK, 0); }
    else if (move.to === C1) { next[A1] = EMPTY; next[D1] = pieceCode(ROOK, 0); }
    else if (move.to === G8) { next[H8] = EMPTY; next[F8] = pieceCode(ROOK, 1); }
    else if (move.to === C8) { next[A8] = EMPTY; next[D8] = pieceCode(ROOK, 1); }
  }

  // Rights die with the king, with a rook that moves, and with a rook that is
  // captured on its home corner (which is why `to` is checked as well).
  let rights = castling;
  if (type === KING) rights &= side === 0 ? ~(CASTLE_WHITE_KING | CASTLE_WHITE_QUEEN) : ~(CASTLE_BLACK_KING | CASTLE_BLACK_QUEEN);
  for (const square of [move.from, move.to]) {
    if (square === H1) rights &= ~CASTLE_WHITE_KING;
    else if (square === A1) rights &= ~CASTLE_WHITE_QUEEN;
    else if (square === H8) rights &= ~CASTLE_BLACK_KING;
    else if (square === A8) rights &= ~CASTLE_BLACK_QUEEN;
  }

  // A double push publishes its ep square only when a pawn could actually
  // capture there — FIDE's position-identity rule, and the one that keeps two
  // otherwise identical positions from counting as one for repetition. The
  // capturer stands BESIDE THE DESTINATION (the pushed pawn's own rank), not
  // beside the square it hopped over: a pawn a rank further up can never take
  // it, and publishing that square would offer a capture that does not exist.
  let published: number | null = null;
  if (type === PAWN && Math.abs(rowOf(move.to) - rowOf(move.from)) === 2) {
    const skipped = (move.from + move.to) / 2;
    const foe = otherSeat(side);
    const capturer = pieceCode(PAWN, foe);
    for (const dFile of [-1, 1]) {
      const file = fileOf(move.to) + dFile;
      if (file < 0 || file > 7) continue;
      const beside = at(file, rowOf(move.to));
      if (next[beside] !== capturer) continue;
      // …and the capture must be LEGAL, not merely adjacent: FIDE counts a
      // right nobody can exercise as no right at all when it decides whether
      // two positions are the same, and a pawn pinned along the rank it
      // stands on is the classic case (b5 pinned by a rook on h5 with your
      // king on a5 cannot take on c6).
      const probe = next.slice();
      probe[skipped] = capturer;
      probe[beside] = EMPTY;
      probe[move.to] = EMPTY;
      const king = kingSquare(probe, foe);
      if (king !== null && !isAttacked(probe, king, side)) {
        published = skipped;
        break;
      }
    }
  }

  return { board: next, castling: rights, ep: published, irreversible };
}

/**
 * Every legal move for the side to move — the engine's answer, exported so a
 * board paints its target dots from the rules instead of guessing them (the
 * `landingRow` precedent). Malformed envelopes answer an empty list rather than
 * throwing: a retired format should draw a board with nothing to tap, not a
 * crashed card.
 */
export function chessLegalMoves(state: ChessState): { from: number; to: number; promo?: number }[] {
  if (!isReadableState(state)) return [];
  const side = state.turn;
  const king = pieceCode(KING, side);
  return pseudoMoves(state.board, side, state.ep, state.castling).filter((move) => {
    const after = playRaw(state.board, move, side, state.ep, state.castling);
    const home = after.board.indexOf(king);
    return home !== -1 && !isAttacked(after.board, home, otherSeat(side));
  });
}

/* ── Position identity (for repetition) ──────────────────────────────────── */

const GLYPHS = ".PNBRQKpnbrqk";

/** FNV-1a, 32-bit. Two rounds with different offsets make a 64-bit key. */
function fnv(text: string, offset: number): number {
  let hash = offset >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A position's identity: the board, whose turn it is, the castling rights and
 * the ep square — the four facts FIDE says make two positions the same. Hashed
 * to 13 characters rather than stored in full: ~100 of these fit in the state
 * against ~7 KB of raw keys, and a 64-bit key over a hundred entries has a
 * collision chance around 1 in 10^15, which is not a rules risk.
 */
export function positionKey(
  board: readonly number[],
  turn: Seat,
  castling: number,
  ep: number | null
): string {
  const text = `${board.map((p) => GLYPHS[p] ?? "?").join("")}|${turn}${castling}${ep ?? "-"}`;
  return fnv(text, 2166136261).toString(36) + fnv(text, 2654435761).toString(36);
}

/* ── Notation ────────────────────────────────────────────────────────────── */

/**
 * One move in algebraic notation, computed from the position BEFORE it: SAN is
 * only unambiguous with the board in front of you, so it is derived at play
 * time and stored, not parsed back later. Display only — the coordinate string
 * in `moves` is what replays.
 */
function toSan(
  state: ChessState,
  legal: readonly Raw[],
  move: Raw,
  after: { board: number[]; mate: boolean; check: boolean }
): string {
  const side = state.turn;
  const piece = state.board[move.from];
  const type = pieceType(piece);
  const target = squareName(move.to);
  const isCastle = type === KING && Math.abs(fileOf(move.to) - fileOf(move.from)) === 2;
  const isCapture =
    state.board[move.to] !== EMPTY ||
    (type === PAWN && state.ep !== null && move.to === state.ep && state.board[move.to] === EMPTY);

  let body: string;
  if (isCastle) {
    body = move.to === G1 || move.to === G8 ? "O-O" : "O-O-O";
  } else if (type === PAWN) {
    body = isCapture ? `${FILES[fileOf(move.from)]}x${target}` : target;
    if (move.promo) body += `=${GLYPHS[move.promo]?.toUpperCase() ?? ""}`;
  } else {
    // Disambiguation: which of the same pieces could have made this move?
    // Name the file if that is enough, else the rank, else both.
    const rivals = legal.filter(
      (m) =>
        m.from !== move.from &&
        m.to === move.to &&
        pieceType(state.board[m.from]) === type &&
        pieceColor(state.board[m.from]) === side
    );
    let qualifier = "";
    if (rivals.length > 0) {
      const sameFile = rivals.some((m) => fileOf(m.from) === fileOf(move.from));
      const sameRow = rivals.some((m) => rowOf(m.from) === rowOf(move.from));
      if (!sameFile) qualifier = FILES[fileOf(move.from)];
      else if (!sameRow) qualifier = String(8 - rowOf(move.from));
      else qualifier = squareName(move.from);
    }
    body = `${GLYPHS[piece]?.toUpperCase() ?? ""}${qualifier}${isCapture ? "x" : ""}${target}`;
  }

  return `${body}${after.mate ? "#" : after.check ? "+" : ""}`;
}

/* ── Draws that need no claim ────────────────────────────────────────────── */

/**
 * Dead position: neither side can mate even with the worst help. K vs K, a
 * lone minor against a bare king, and bishops of one colour against bishops of
 * the same colour. K+B vs K+N is deliberately NOT here — that one is mateable.
 */
function insufficientMaterial(board: readonly number[]): boolean {
  const minors: { type: number; seat: Seat; dark: boolean }[] = [];
  for (let i = 0; i < CHESS_SQUARES; i++) {
    const piece = board[i];
    const type = pieceType(piece);
    const seat = pieceColor(piece);
    if (type === EMPTY || seat === null || type === KING) continue;
    if (type === PAWN || type === ROOK || type === QUEEN) return false;
    minors.push({ type, seat, dark: (fileOf(i) + rowOf(i)) % 2 === 0 });
  }
  if (minors.length === 0) return true;
  if (minors.length === 1) return true;
  return minors.length === 2 && minors.every((m) => m.type === BISHOP && m.dark === minors[0].dark);
}

/** Threefold, counted inside the current irreversible run. */
function repetitionCount(keys: readonly string[], key: string): number {
  let count = 0;
  for (const k of keys) if (k === key) count++;
  return count;
}

/* ── Envelope guard ──────────────────────────────────────────────────────── */

/**
 * Can this engine READ this state? `games.state` is jsonb, so a row can hold a
 * shape no engine ever wrote; an engine that spread `undefined` across a board
 * would answer that with a 500 instead of with a sentence the mover can act
 * on. Nothing here repairs a state — it refuses it.
 */
function isReadableState(state: ChessState | null | undefined): state is ChessState {
  if (!state || typeof state !== "object") return false;
  if (state.v !== GAME_STATE_VERSION) return false;
  if (!Array.isArray(state.board) || state.board.length !== CHESS_SQUARES) return false;
  if (!state.board.every((p) => Number.isInteger(p) && p >= 0 && p <= 12)) return false;
  if (state.turn !== 0 && state.turn !== 1) return false;
  if (!Number.isInteger(state.castling) || state.castling < 0 || state.castling > 15) return false;
  if (state.ep !== null && (!Number.isInteger(state.ep) || state.ep < 0 || state.ep > 63)) return false;
  if (!Number.isInteger(state.halfmove) || state.halfmove < 0) return false;
  if (!Array.isArray(state.moves) || !Array.isArray(state.san) || !Array.isArray(state.keys)) return false;
  if (kingSquare(state.board, 0) === null || kingSquare(state.board, 1) === null) return false;
  return true;
}

/** The coordinate string a move records: "e2e4", "e7e8q", "e1g1". */
function moveText(move: Raw): string {
  const suffix = move.promo ? (GLYPHS[move.promo]?.toLowerCase() ?? "") : "";
  return `${squareName(move.from)}${squareName(move.to)}${suffix}`;
}

/* ── The engine ──────────────────────────────────────────────────────────── */

export const chess: GameEngine<ChessState, ChessMove> = {
  kind: "chess",
  label: "Chess",
  icon: "♟️",
  moveSchema: chessMoveSchema,
  /**
   * 64 KB. The position itself is ~130 bytes and never grows; what grows is the
   * history — roughly 20 bytes a ply for the coordinate move, its SAN and its
   * position key. A 400-ply game is ~8 KB. The 50-move clock is what makes the
   * tail finite: it ends any game that stops making progress, so the only way
   * to approach the ceiling is a genuine marathon of captures and pawn pushes,
   * and the ceiling is there to catch a forged write rather than to be reached.
   */
  maxStateBytes: 65_536,

  initialState(): ChessState {
    const board = OPENING.slice();
    return {
      v: GAME_STATE_VERSION,
      board,
      turn: 0,
      castling: CASTLE_WHITE_KING | CASTLE_WHITE_QUEEN | CASTLE_BLACK_KING | CASTLE_BLACK_QUEEN,
      ep: null,
      halfmove: 0,
      moves: [],
      san: [],
      keys: [positionKey(board, 0, 15, null)],
      result: null,
    };
  },

  seatOf(state): Seat | null {
    return state.result ? null : state.turn;
  },

  applyMove(state, move, seat): ApplyResult<ChessState> {
    // The envelope is checked FIRST, before the turn and before the result:
    // "not your turn" or "already over" would be a verdict about a board this
    // engine cannot even read, and the route turns those into a 409 that tells
    // the client to refetch a row that will never parse. A state we did not
    // write is refused (400), never repaired and never thrown on.
    if (!isReadableState(state)) return { ok: false, reason: "invalid-move" };
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== state.turn) return { ok: false, reason: "not-your-turn" };

    const side = state.turn;
    const legal = chessLegalMoves(state);
    const chosen = legal.find(
      (m) =>
        m.from === move.from &&
        m.to === move.to &&
        (m.promo === undefined ? move.promotion === undefined : GLYPHS[m.promo]?.toLowerCase() === move.promotion)
    );
    if (!chosen) return { ok: false, reason: "invalid-move" };

    const after = playRaw(state.board, chosen, side, state.ep, state.castling);
    const foe = otherSeat(side);
    const check = inCheck(after.board, foe);
    const foeMoves = pseudoMoves(after.board, foe, after.ep, after.castling).filter((m) => {
      const next = playRaw(after.board, m, foe, after.ep, after.castling);
      const home = next.board.indexOf(pieceCode(KING, foe));
      return home !== -1 && !isAttacked(next.board, home, side);
    });
    const mate = check && foeMoves.length === 0;
    const stalemate = !check && foeMoves.length === 0;

    const key = positionKey(after.board, foe, after.castling, after.ep);
    const keys = after.irreversible ? [key] : [...state.keys, key];
    const halfmove = after.irreversible ? 0 : state.halfmove + 1;
    const moves = [...state.moves, moveText(chosen)];
    const san = [...state.san, toSan(state, legal, chosen, { board: after.board, mate, check })];

    /** Precedence: a mate outranks every draw, and a draw by move order below. */
    let result: ChessState["result"] = null;
    if (mate) result = { winner: side, reason: "checkmate" };
    else if (stalemate) result = { winner: null, reason: "stalemate" };
    else if (insufficientMaterial(after.board)) result = { winner: null, reason: "material" };
    else if (repetitionCount(keys, key) >= 3) result = { winner: null, reason: "repetition" };
    else if (halfmove >= 100) result = { winner: null, reason: "fifty" };

    return {
      ok: true,
      state: {
        v: state.v,
        board: after.board,
        // The turn still advances on the finishing move; seatOf consults
        // `result` first, so the value is inert — and a replayed history reads
        // naturally.
        turn: foe,
        castling: after.castling,
        ep: after.ep,
        halfmove,
        moves,
        san,
        keys,
        result,
      },
      finished: result !== null,
      winnerSeat: result ? result.winner : null,
      reason: result?.reason,
    };
  },
};
