import { z } from "zod";

/**
 * The Games contract — pure types and constants shared by the SERVER (where the
 * engine is authoritative) and the CLIENT (where the same engine only buys
 * latency). The design contract is docs/GAMES.md; this file is the part both
 * sides compile against.
 *
 * Dependency rule: nothing here may import Drizzle, the schema, or React. Like
 * lib/constants.ts, it is imported from both worlds, so it stays a leaf — zod
 * is the one allowed dependency because the wire schemas live beside the rules
 * they validate rather than in a second file that can drift from them.
 */

/* ── Constants ───────────────────────────────────────────────────────────── */

/**
 * How long an unanswered invite stays acceptable. There is no scheduler finer
 * than daily on a Vercel Hobby deployment, so expiry is LAZY: flipped on read
 * (gameViewForUser) with the cleanup sweep as the backstop. Seven days is long
 * enough that a weekend away does not kill an invite and short enough that the
 * hub never fills with ghosts.
 */
export const GAME_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * An ACTIVE game with no move for this long is abandoned by the same lazy
 * check + sweep. Deliberately generous (a month): a stalled game costs nothing
 * while it sits, and retiring one early would delete a position someone might
 * still finish. There are no turn clocks in MatChat games, by design.
 */
export const GAME_STALE_ABANDON_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The `v` every stored state carries. A state format change bumps the engine's
 * version and old rows are rejected rather than misread — the cheap insurance
 * jsonb buys over a column per field.
 */
export const GAME_STATE_VERSION = 1;

/** Games are two-player in the MVP; `game_players.seat` keeps N possible. */
/** Maximum seats supported by the largest game in the library (Hokm). */
export const GAME_MAX_PLAYERS = 4;

/** Two-player games still use seats 0 and 1; Hokm uses all four. */

/* ── Core vocabulary ─────────────────────────────────────────────────────── */

/** An engine's player identity. Routes translate user ids; engines never see one. */
export type Seat = 0 | 1 | 2 | 3;

/**
 * The registry's keys. Adding a game adds one literal here, one engine module,
 * one registry line, one board component — and nothing else (no route, schema,
 * realtime or card changes; that invariant is what §50-§56 of the verify
 * harness police). Connect 4 was added exactly that way in Phase 2: the two
 * literals below are the only kinds the server can be asked for, and both come
 * from the same registry the routes, hub and cards read.
 */
export type GameKind =
  | "tictactoe"
  | "connect4"
  | "eightball"
  | "hokm"
  | "hokm2"
  | "chess"
  | "uno"
  | "uno2"
  | "backgammon";

/** Lifecycle of a session. Every arrow is one conditional UPDATE (CAS). */
export type GameStatus =
  | "invited"
  | "active"
  | "finished"
  | "declined"
  | "expired"
  | "abandoned";

/** Statuses a game can never leave. Rematch creates a NEW row instead. */
export const TERMINAL_GAME_STATUSES: readonly GameStatus[] = [
  "finished",
  "declined",
  "expired",
  "abandoned",
];

/**
 * The outcome, as the ENGINE states it: winner by seat (null = draw) plus a
 * reason from the kind's own vocabulary ("line", "full", "resign", …). It is
 * part of the state envelope so resign — which is infrastructure, not a kind —
 * can write a result without knowing anything about a board, and so the
 * queries layer can map seat → winner_user_id uniformly.
 */
export interface GameResultPayload {
  winner: Seat | null;
  reason: string;
  /** Kind-owned render detail (e.g. the winning line). Never read by infra. */
  [extra: string]: unknown;
}

/** What EVERY stored state carries, whatever the game. */
export interface StateEnvelope {
  v: number;
  result: GameResultPayload | null;
}

/** The other seat. Kept a function so `1 - seat` never appears inline again. */
export function otherSeat(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}

/** Seats in turn order for party games. */
export function nextSeat(seat: Seat, count = GAME_MAX_PLAYERS): Seat {
  return ((seat + 1) % count) as Seat;
}

/* ── The engine interface ────────────────────────────────────────────────── */

export type ApplyOk<S> = {
  ok: true;
  /** The new state — a fresh object; engines never mutate their input. */
  state: S;
  finished: boolean;
  /** Meaningful when finished; null there = draw. */
  winnerSeat: Seat | null;
  /** The kind's own word for why it ended ("line", "full", "resign", …). */
  reason?: string;
};

export type ApplyErr = {
  ok: false;
  /** Stable machine-readable cause: "not-your-turn" | "game-over" | "invalid-move". */
  reason: string;
};

export type ApplyResult<S> = ApplyOk<S> | ApplyErr;

/**
 * One game's rules, pure and total.
 *
 * Methods are declared with the shorthand form on purpose: TypeScript compares
 * interface methods bivariantly, which is what lets `GameEngine<TicTacToeState,
 * TicTacToeMove>` be registered as the erased `AnyGameEngine` below without a
 * single cast. The erasure is sound because a route only ever hands an engine
 * (a) a state that engine itself produced and (b) a move that engine's own
 * `moveSchema` just parsed — both facts the route layer guarantees by loading
 * `kind` before it touches the payload.
 *
 * WHY applyMove AND NOT validateMove + applyMove: two functions would invite
 * divergence — a move the validator waved through and the applier rejected (or
 * worse, applied differently). One call decides legality and produces the
 * successor atomically; the route maps `ok:false` to a 400 and never writes.
 *
 * WHY NO getStatus: the state already carries `result`, and the lifecycle
 * column carries status. A third opinion would be a drift bug with a type
 * signature.
 */
export interface GameEngine<S extends StateEnvelope = StateEnvelope, M = unknown> {
  /** Registry key; also what the `games.kind` column stores. */
  readonly kind: GameKind;
  /** Human name for cards, hub rows and push previews ("Tic-Tac-Toe"). */
  readonly label: string;
  /** Emoji identity for text surfaces — no asset pipeline (approved design). */
  readonly icon: string;
  /**
   * The wire schema for ONE move. Strict: unknown keys are rejected, because
   * the move body is the only game input a client may send and a permissive
   * schema is where forged fields would smuggle themselves in.
   */
  readonly moveSchema: z.ZodType<M, M>;
  /**
   * Growth guard on the serialized state, asserted by the verify harness and
   * checked by the move route before it writes. Bounds are kind knowledge
   * (a full tic-tac-toe is ~150 bytes; a pathological chess game is ~15 KB),
   * so the number lives with the kind, not in a global constant.
   */
  readonly maxStateBytes: number;
  /**
   * The opening position. Seat 0 moves first in every kind whose opening
   * position has no first player of its own, so "who starts" is normally a
   * seat-assignment fact (challenger takes seat 0; a rematch rotates the
   * seats) rather than an engine parameter. An engine that DEALS may open on
   * another seat — Hokm's hâkem is chosen by flipping for an Ace — and
   * `seatOf(initialState())` is the authority the accept path reads.
   *
   * `seed` is for the kinds that deal: a game with hidden information has to get
   * its randomness from somewhere, and an engine that takes a seed can be handed
   * one to reproduce a position exactly. The server calls this with no argument,
   * so the engine mints its own seed and KEEPS IT IN THE STATE — which is what
   * makes `moves` replayable over a deal nobody can re-derive.
   */
  initialState(seed?: number): S;
  /**
   * How many seats the game fills. Two is the default and stays implicit for
   * the 1v1 kinds; Hokm's four-player table says 4. This is the registry's
   * answer to "how many opponents must a challenge name?" and "how many seats
   * does a view have to hydrate?" — so the queries layer sizes a party without
   * ever naming a kind.
   */
  readonly seats?: number;
  /** Whose turn it is; null once `result` is set. */
  seatOf(state: S): Seat | null;
  /**
   * Shape the stored state for ONE viewer, or for nobody at all (null). Games
   * of perfect information omit it; games with hidden information return a copy
   * with everybody else's private material removed. The server keeps the
   * unredacted state and applies moves against it — this only decides what
   * leaves the process. It is a hook on the engine rather than a branch in the
   * queries layer because WHICH fields are private is kind knowledge, and the
   * alternative was the queries layer naming Hokm to blank `hands`.
   */
  redact?(state: S, viewer: Seat | null): S;
  /**
   * Which SIDE a seat plays for, in the games where seats share one — Hokm's
   * partnerships, seats 0+2 against 1+3. Absent for every game where a seat IS
   * a side, which is all the others. Infrastructure reads it for the one
   * question it cannot answer alone: when somebody concedes a team game, WHO
   * won? Naming a partnership here would put a kind's rules in the queries
   * layer; asking the engine keeps them where they belong.
   */
  sideOf?(state: S, seat: Seat): number;
  /**
   * Decide legality and produce the successor in one pure call. `seat` is the
   * mover as the ROUTE established it (from game_players, never from the
   * request), so an engine cannot be tricked into applying a move for the wrong
   * player even by its own server's caller.
   */
  applyMove(state: S, move: M, seat: Seat): ApplyResult<S>;
}

/**
 * The erased form the registry, routes and queries layer speak. Callers pass
 * `unknown` moves (post-schema-parse) and `StateEnvelope` states (post-jsonb);
 * the bivariance note above is why that is sound and not a cast.
 */
export type AnyGameEngine = GameEngine<StateEnvelope, unknown>;
