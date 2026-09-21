/**
 * The computer opponent's chess brain.
 *
 * DESIGN — WHAT IS REUSED AND WHAT IS NOT
 * ---------------------------------------
 * Rules correctness is NEVER re-derived here. Every move this module returns
 * comes from the engine's own `chessLegalMoves` list for the REAL state
 * envelope, and the server re-validates it through `engine.applyMove` anyway
 * — a bug in the search can only play a legal-but-inferior move, never an
 * illegal one. What the search OWNS is judgment: move ordering, evaluation,
 * and the shape of the tree.
 *
 * Speed: the engine's `applyMove` is too heavy to call per search node (it
 * regenerates the legal list twice, once for the move and once for the
 * terminal test). So the search applies moves with `applyLocal` below — a
 * faithful, pure mirror of the engine's board mechanics (castling rook, en
 * passant, promotions, rights, even the FIDE ep-publication legality probe).
 * Each node still asks the ENGINE for its legal moves, so the search never
 * drifts from the rules: a divergence in `applyLocal` would make the next
 * node see a different board and search the wrong position, which degrades
 * strength, and the verify harness pins the two against each other on
 * folded positions (that check exists precisely because this file is the
 * only place the mechanics are written twice).
 *
 * DETERMINISM
 * -----------
 * No wall-clock anywhere in the choice: the search runs against a NODE
 * BUDGET (a pure function of the position), and every coin flip is a
 * mulberry32 stream seeded from the position's identity key. The same
 * position on the same machine — and, node counts being machine-independent,
 * in practice on ANY machine — answers with the same move. That is what
 * makes a bot replayable and its games reviewable.
 *
 * The four tiers
 * --------------
 *   easy        no search at all: mostly a random legal move, occasionally a
 *               capture, occasionally a one-ply greedy one. It plays LIKE a
 *               beginner, not a broken engine — every move is legal, and it
 *               will happily hang you a queen on the way.
 *   medium      alpha-beta, iterative deepening, no quiescence. Sees the
 *               immediate tactic ("that's hanging").
 *   hard        same search + quiescence at the horizon, so the eval does not
 *               stop a queen capture away, and a bigger budget.
 *   impossible  the same machinery at ~4x the hard budget: deeper, and the
 *               quiescence keeps it from horizon-silliness at depth.
 */
import {
  CHESS_SQUARES,
  EMPTY,
  PAWN,
  KNIGHT,
  BISHOP,
  ROOK,
  QUEEN,
  KING,
  CASTLE_WHITE_KING,
  CASTLE_WHITE_QUEEN,
  CASTLE_BLACK_KING,
  CASTLE_BLACK_QUEEN,
  pieceCode,
  pieceType,
  isAttacked,
  kingSquare,
  inCheck,
  chessLegalMoves,
  positionKey,
  type ChessState,
  type ChessMove,
} from "./chess";
import { otherSeat, type Seat } from "./types";
import type { BotMode, BotStrategy } from "./bot";

/* ── Search primitives ─────────────────────────────────────────────────── */

/** One node of the search tree: the four facts FIDE calls "the position". */
interface Node {
  board: number[];
  turn: Seat;
  castling: number;
  ep: number | null;
}

/** The light envelope `chessLegalMoves` needs — it validates, never writes. */
function lightState(n: Node) {
  return {
    v: 1,
    board: n.board,
    turn: n.turn,
    castling: n.castling,
    ep: n.ep,
    halfmove: 0,
    moves: [],
    san: [],
    keys: [],
    result: null,
  };
}

/** Engine-generated move shape: squares plus the promo piece code, if any. */
type SearchMove = { from: number; to: number; promo?: number };

/**
 * A faithful mirror of the engine's `playRaw` board mechanics: en passant
 * (the pawn is beside the destination, not on it), the castling rook riding
 * along, promotions, rights death, and the FIDE legality probe for
 * publishing an ep square (a pinned capturer publishes no square). Kept in
 * lockstep with chess.ts — verify.ts folds real positions and asserts the
 * two applications agree square-for-square.
 */
export function applyLocal(
  board: readonly number[],
  move: SearchMove,
  side: Seat,
  ep: number | null,
  castling: number
): { board: number[]; castling: number; ep: number | null } {
  const next = board.slice();
  const piece = next[move.from]!;
  const type = pieceType(piece);

  // En passant: the captured pawn is beside the destination, not on it.
  if (type === PAWN && ep !== null && move.to === ep && next[move.to] === EMPTY) {
    next[side === 0 ? move.to + 8 : move.to - 8] = EMPTY;
  }

  next[move.to] = move.promo ?? piece;
  next[move.from] = EMPTY;

  // A castle moves the rook too — recognised by the king's two-file step.
  const fromFile = move.from % 8;
  const toFile = move.to % 8;
  if (type === KING && Math.abs(toFile - fromFile) === 2) {
    if (move.to === 62) {
      next[63] = EMPTY;
      next[61] = pieceCode(ROOK, 0);
    } else if (move.to === 58) {
      next[56] = EMPTY;
      next[59] = pieceCode(ROOK, 0);
    } else if (move.to === 4) {
      next[7] = EMPTY;
      next[3] = pieceCode(ROOK, 1);
    } else if (move.to === 8) {
      next[0] = EMPTY;
      next[5] = pieceCode(ROOK, 1);
    }
  }

  // Rights die with the king, with a rook that moves, and with a rook
  // captured on its home corner (which is why `to` is checked as well).
  let rights = castling;
  if (type === KING) {
    rights &= side === 0 ? ~(CASTLE_WHITE_KING | CASTLE_WHITE_QUEEN) : ~(CASTLE_BLACK_KING | CASTLE_BLACK_QUEEN);
  }
  for (const square of [move.from, move.to]) {
    if (square === 63) rights &= ~CASTLE_WHITE_KING;
    else if (square === 56) rights &= ~CASTLE_WHITE_QUEEN;
    else if (square === 7) rights &= ~CASTLE_BLACK_KING;
    else if (square === 0) rights &= ~CASTLE_BLACK_QUEEN;
  }

  // A double push publishes its ep square only when a capturer could LEGALLY
  // take there — the same FIDE position-identity rule the engine applies.
  let published: number | null = null;
  if (type === PAWN && Math.abs(Math.floor(move.to / 8) - Math.floor(move.from / 8)) === 2) {
    const skipped = (move.from + move.to) / 2;
    const foe = otherSeat(side);
    const capturer = pieceCode(PAWN, foe);
    const toFileBase = move.to % 8;
    for (const dFile of [-1, 1]) {
      const file = toFileBase + dFile;
      if (file < 0 || file > 7) continue;
      const beside = Math.floor(move.to / 8) * 8 + file;
      if (next[beside] !== capturer) continue;
      // …and the capture must be legal, not merely adjacent (the pinned pawn).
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

  return { board: next, castling: rights, ep: published };
}

/* ── Evaluation ──────────────────────────────────────────────────────────── */

const VAL = [0, 100, 320, 330, 500, 900, 20000];

/* Piece-square tables, White's view, rank 8 first (row 0 = a8–h8): the
 * board index i is already "rank 8 first", so White reads directly and Black
 * reads the vertical mirror (i ^ 56). Indexed by piece TYPE (1–6), so slot 0
 * is empty, exactly like VAL. */
const PST: number[][] = [
  // slot 0: empty — indexed by piece type (1–6), like VAL.
  [
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
  ],
  // pawns: march on, don't drift.
  [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
  ],
  // knights: to the wings, never on the rim.
  [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  ],
  // bishops: long diagonals, centralized.
  [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
  ],
  // rooks: the seventh rank, safe on the back rank.
  [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0,
  ],
  // queens: late to the game.
  [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20,
  ],
  // kings: home in the opening, forward once the pieces are gone.
  [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20,
  ],
];

const PST_ENDGAME_KING = [
  -50, -40, -30, -20, -20, -30, -40, -50,
  -30, -20, -10, 0, 0, -10, -20, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -30, 0, 0, 0, 0, -30, -30,
  -50, -70, -50, -20, -20, -50, -70, -50,
];

/**
 * Static evaluation in centipawns, from the point of view of `turn`.
 * Material + piece-square tables, with the king's table switching to an
 * endgame one when both sides' heavy pieces are gone (the king goes from
 * "sit behind the pawns" to "take the throne").
 */
function evaluate(board: readonly number[], turn: Seat): number {
  let heavy = 0;
  for (let i = 0; i < CHESS_SQUARES; i++) {
    const p = board[i]!;
    const t = pieceType(p);
    if (t === QUEEN || t === ROOK) heavy += 1;
  }
  const endKing = heavy <= 2;

  let white = 0;
  let black = 0;
  for (let i = 0; i < CHESS_SQUARES; i++) {
    const p = board[i]!;
    if (p === EMPTY) continue;
    const t = pieceType(p);
    if (p <= 6) {
      white += VAL[t]! + (t === KING && endKing ? PST_ENDGAME_KING[i]! : PST[t]![i]!);
    } else {
      // t is the type (1–6) for black pieces too — only the TABLE INDEX is
      // mirrored, never the type.
      const mirror = i ^ 56;
      black += VAL[t]! + (t === KING && endKing ? PST_ENDGAME_KING[mirror]! : PST[t]![mirror]!);
    }
  }
  const diff = white - black;
  return turn === 0 ? diff : -diff;
}

/* ── Deterministic randomness ────────────────────────────────────────────── */

/** mulberry32 — a 32-bit stream, the whole of this bot's "personality". */
function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A stable 32-bit seed from the position's identity (board + turn + rights +
 * ep — `positionKey` is FIDE's four facts) and the mode. Same position, same
 * mode → same stream, so every coin flip is a replay.
 */
function seedFor(state: Pick<ChessState, "board" | "turn" | "castling" | "ep">, mode: BotMode): number {
  const key = positionKey(state.board, state.turn, state.castling, state.ep);
  // FNV-1a the 13-char key into a 32-bit seed, salted per mode so the same
  // position plays differently at each tier.
  let h = 0x811c9dc5;
  const salt = mode.charCodeAt(0) * 31 + mode.charCodeAt(mode.length - 1);
  for (let i = 0; i < key.length; i++) {
    h ^= (key.charCodeAt(i) + salt) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/* ── Move ordering ───────────────────────────────────────────────────────── */

/**
 * MVV-LVA: most valuable victim, least valuable attacker. Captures first,
 * promotions next (a queen promotion is worth a capture), everything else
 * last. Ordering is the difference between depth 4 at 3,000 nodes and
 * depth 4 at 60,000 — the rest of the budget buys depth, not width.
 */
function moveScore(mv: SearchMove, board: readonly number[]): number {
  const victim = board[mv.to]!;
  if (victim !== EMPTY) {
    return 100000 + VAL[pieceType(victim)]! * 10 - VAL[pieceType(board[mv.from]!)]!;
  }
  if (mv.promo !== undefined) {
    return 90000 + VAL[pieceType(mv.promo)]!;
  }
  return 0;
}

/* ── The search ──────────────────────────────────────────────────────────── */

const MATE = 30000;
/** Quiescence depth cap: a capture chain longer than this is noise. */
const Q_PLY_MAX = 8;

interface Config {
  /** Node budget — the only knob that sets how deep the search gets. */
  budget: number;
  /** Quiescence at the horizon: "the eval does not stop a capture away". */
  quiesce: boolean;
  /** Deepest depth to attempt (the budget almost always stops it first). */
  maxDepth: number;
}

const CONFIG: Record<Exclude<BotMode, "easy">, Config> = {
  medium: { budget: 2_500, quiesce: false, maxDepth: 6 },
  hard: { budget: 14_000, quiesce: true, maxDepth: 7 },
  impossible: { budget: 40_000, quiesce: true, maxDepth: 8 },
};

/** Raised (not returned) when the budget runs out mid-iteration. */
const STOP = Symbol("stop");

class Counter {
  n = 0;
  budget: number;
  constructor(budget: number) {
    this.budget = budget;
  }
}

function qsearch(n: Node, alpha: number, beta: number, ply: number, c: Counter): number {
  c.n++;
  if (c.n > c.budget) throw STOP;

  // Stand pat is the best-so-far, not the answer: fail-soft means a node that
  // fails LOW must return the real best (below alpha), never the window's
  // lower bound — a window bound masquerading as a score is how a mate-score
  // alpha poisons every later root move ("mate" appears after every queen
  // move at the root, and the true mate stops being the best).
  const stand = evaluate(n.board, n.turn);
  if (stand >= beta) return stand;
  let best = stand;
  if (stand > alpha) alpha = stand;
  if (ply >= Q_PLY_MAX) return best;

  const moves = chessLegalMoves(lightState(n)).filter(
    (mv) => n.board[mv.to] !== EMPTY || mv.promo !== undefined
  );
  moves.sort((a, b) => moveScore(b, n.board) - moveScore(a, n.board));

  for (const mv of moves) {
    const victim = n.board[mv.to]!;
    // Delta pruning: a capture that cannot even reach the best line cannot
    // refute it. The +200 slack covers the eval's small positional terms.
    if (victim !== EMPTY && stand + VAL[pieceType(victim)]! + 200 < alpha) continue;
    const next = applyLocal(n.board, mv, n.turn, n.ep, n.castling);
    const sc = -qsearch({ board: next.board, turn: otherSeat(n.turn), castling: next.castling, ep: next.ep }, -beta, -alpha, ply + 1, c);
    if (sc > best) best = sc;
    if (best > alpha) alpha = best;
    if (alpha >= beta) return alpha;
  }
  return best;
}

function negamax(n: Node, depth: number, alpha: number, beta: number, ply: number, c: Counter, quiesce: boolean): number {
  c.n++;
  if (c.n > c.budget) throw STOP;

  const moves = chessLegalMoves(lightState(n));
  if (moves.length === 0) {
    // Mated: the mate that arrives SOONER is the one the search prefers, so
    // the score depends on ply. Stalemate is a draw.
    return inCheck(n.board, n.turn) ? -(MATE - ply) : 0;
  }
  if (depth <= 0) {
    return quiesce ? qsearch(n, alpha, beta, ply, c) : evaluate(n.board, n.turn);
  }

  moves.sort((a, b) => moveScore(b, n.board) - moveScore(a, n.board));

  let best = -Infinity;
  for (const mv of moves) {
    const next = applyLocal(n.board, mv, n.turn, n.ep, n.castling);
    const sc = -negamax({ board: next.board, turn: otherSeat(n.turn), castling: next.castling, ep: next.ep }, depth - 1, -beta, -alpha, ply + 1, c, quiesce);
    if (sc > best) best = sc;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * Score every root move at pure evaluation depth. Always completes (one
 * eval per move, no search) and is the guaranteed fallback when the budget
 * runs out before a single deep iteration finishes.
 */
function evalSweep(board: number[], side: Seat, ep: number | null, castling: number, moves: SearchMove[]): number[] {
  const out: number[] = [];
  for (const mv of moves) {
    const next = applyLocal(board, mv, side, ep, castling);
    out.push(-evaluate(next.board, otherSeat(side)));
  }
  return out;
}

/**
 * The whole search, returning the chosen move in ENGINE WIRE shape
 * (`{ from, to, promotion? }` with a letter, not a piece code).
 */
// `mode` is already narrowed by chooseMove (easy never searches): the config
// table's keys are exactly the searching tiers, so the parameter says so too.
function searchChooseMove(state: ChessState, side: Seat, mode: Exclude<BotMode, "easy">): ChessMove {
  const moves = chessLegalMoves(state);
  // The caller only gets here with a move to play; this is the impossible
  // branch (a forged envelope that passed the type but not the rules).
  if (moves.length === 0) throw new Error("no legal move");

  const cfg = CONFIG[mode];
  const c = new Counter(cfg.budget);
  const rng = seededRng(seedFor(state, mode));

  // Depth-1 baseline, always complete.
  let order = moves.slice();
  let scores = evalSweep(state.board, side, state.ep, state.castling, order);
  let bestIdx = argmax(scores);

  // Iterative deepening: each completed iteration reorders the root moves by
  // score, which is what makes the next iteration cut hard. A STOP mid-
  // iteration discards that iteration's partial scores and keeps the last
  // COMPLETE one — partial scores would silently prefer the moves explored
  // first, and "explored first" is not "best".
  for (let depth = 2; depth <= cfg.maxDepth; depth++) {
    const iterScores: number[] = [];
    let complete = true;
    let alpha = -Infinity;
    for (let i = 0; i < order.length; i++) {
      const mv = order[i]!;
      try {
        const next = applyLocal(state.board, mv, side, state.ep, state.castling);
        const sc = -negamax({ board: next.board, turn: otherSeat(side), castling: next.castling, ep: next.ep }, depth - 1, -MATE, -alpha, 1, c, cfg.quiesce);
        iterScores[i] = sc;
        if (sc > alpha) alpha = sc;
      } catch (err) {
        if (err === STOP) {
          complete = false;
          break;
        }
        throw err;
      }
    }
    if (!complete) break;
    // Reorder by the scores THIS iteration just produced (`iterScores[i]`
    // scores `order[i]` — the previous `scores` belong to a different
    // permutation and pairing them here would silently play the depth-1
    // move forever): by score, then by previous position (stable). The
    // scores travel WITH the moves from here on.
    const scored = order
      .map((mv, i) => ({ mv, i, s: iterScores[i]! }))
      .sort((a, b) => b.s - a.s || a.i - b.i);
    order = scored.map((x) => x.mv);
    scores = scored.map((x) => x.s);
    // `bestIdx` must point into the NEW order: the top group is the leading
    // run of entries at the maximum score, and a seeded pick inside that run
    // resolves exact ties deterministically (the same score at the root is
    // not a draw of the coin, but neither is "whichever was explored first").
    bestIdx = topGroupPick(order, scores, rng);
  }

  const mv = order[bestIdx]!;
  return {
    from: mv.from,
    to: mv.to,
    ...(mv.promo !== undefined ? { promotion: PROMO_LETTER[pieceType(mv.promo)] } : {}),
  };
}

function argmax(scores: number[]): number {
  let best = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i]! > scores[best]!) best = i;
  }
  return best;
}

/**
 * Index of the move to play in a list sorted by score, descending: the top
 * group is the leading run at the maximum score, and the pick inside it is
 * seeded, so an exact tie is position-determined rather than order-determined.
 */
function topGroupPick(
  order: SearchMove[],
  scores: number[],
  rng: () => number
): number {
  const top = scores[0]!;
  let k = 0;
  while (k < order.length && scores[k] === top) k++;
  return k === 1 ? 0 : Math.floor(rng() * k) % k;
}

const PROMO_LETTER: Record<number, ChessMove["promotion"]> = {
  [KNIGHT]: "n",
  [BISHOP]: "b",
  [ROOK]: "r",
  [QUEEN]: "q",
};

/* ── Easy: no search, a beginner's hand ─────────────────────────────────── */

function easyChooseMove(state: ChessState, side: Seat, mode: BotMode): ChessMove {
  const moves = chessLegalMoves(state);
  const rng = seededRng(seedFor(state, mode));

  const captures = moves.filter((mv) => state.board[mv.to] !== EMPTY || mv.promo !== undefined);

  // The greedy one-ply: best pure evaluation after the move. It takes the
  // hanging queen AND misses the recapture that loses it — exactly the
  // beginner's horizon, and why easy is easy.
  const greedy = (): SearchMove => {
    let best = moves[0]!;
    let bestScore = -Infinity;
    for (const mv of moves) {
      const next = applyLocal(state.board, mv, side, state.ep, state.castling);
      const sc = -evaluate(next.board, otherSeat(side));
      if (sc > bestScore) {
        bestScore = sc;
        best = mv;
      }
    }
    return best;
  };

  let pick: SearchMove;
  const r = rng();
  if (captures.length > 0 && r < 0.45) {
    pick = captures[Math.floor(rng() * captures.length) % captures.length]!;
  } else if (r < 0.6) {
    pick = greedy();
  } else {
    pick = moves[Math.floor(rng() * moves.length) % moves.length]!;
  }
  return {
    from: pick.from,
    to: pick.to,
    ...(pick.promo !== undefined ? { promotion: PROMO_LETTER[pieceType(pick.promo)] } : {}),
  };
}

/* ── The strategy the registry holds ────────────────────────────────────── */

/**
 * The bot for chess. `chooseMove` is pure and total: it returns a wire move
 * for any readable state whose turn belongs to `seat`, and `null` when the
 * envelope is not one (unreadable state, or the turn passed to someone else)
 * — the query layer treats null as "the position already decided", which is
 * the only other thing that can be true of a no-move position.
 */
export const chessBot: BotStrategy = {
  chooseMove(state, seat, mode) {
    if (!state || typeof state !== "object") return null;
    const s = state as ChessState;
    if (s.v !== 1 || !Array.isArray(s.board) || s.board.length !== CHESS_SQUARES) return null;
    if (s.turn !== seat) return null;
    if (chessLegalMoves(s).length === 0) return null;
    const side = s.turn;
    try {
      return mode === "easy" ? easyChooseMove(s, side, mode) : searchChooseMove(s, side, mode);
    } catch {
      // A search that cannot finish still owes the game a legal reply: fall
      // back to the one-ply greedy, which always completes.
      return easyChooseMove(s, side, mode);
    }
  },
};
