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
/**
 * Maximum seats playable at one table. It was four while Hokm was the largest
 * kind; the property-trading roadmap (docs/MONOPOLY_AUDIT.md, phase 0) seats
 * up to eight, so the bound moved with it. The constant is a CEILING, not a
 * census — every kind simply uses the prefix of seats its own table needs.
 */
export const GAME_MAX_PLAYERS = 8;

/** Two-player games still use seats 0 and 1; Hokm uses all four. */

/* ── Core vocabulary ─────────────────────────────────────────────────────── */

/** An engine's player identity. Routes translate user ids; engines never see one. */
export type Seat = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/**
 * How many chairs ONE table of a kind can have. Two shapes:
 *
 *  - a fixed count — `seats: 4` (Hokm, UNO): every table of the kind is the
 *    same size, and a challenge must name exactly `seats - 1` opponents;
 *  - a host-chosen range — `seats: { min: 2, max: 8 }` (Estates): the host
 *    sizes the table at challenge time and the engine builds the position for
 *    the size it was handed (`InitialStateOptions.seats`).
 *
 * Both forms normalize through `seatRangeOf` below, so no consumer — the
 * challenge counter, the party hydrating reader, the pickers — ever branches
 * on which shape an engine declared.
 */
export interface SeatRange {
  min: number;
  max: number;
}

/**
 * The one answer to "how many tables does this kind seat". Undefined is the
 * two-player default, a number is a fixed table, a range is a host-sized one.
 */
export function seatRangeOf(
  engine: Pick<AnyGameEngine, "seats"> | null | undefined
): SeatRange {
  const seats = engine?.seats;
  if (typeof seats === "number") return { min: seats, max: seats };
  if (seats && typeof seats === "object") return seats;
  return { min: 2, max: 2 };
}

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
  | "backgammon"
  | "estates";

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
 * The session facts an engine's `initialState` may be handed besides a seed.
 *
 * `config` is the host's game settings (map, mode, house rules) AFTER the
 * engine's own `configSchema` has parsed them — the same contract as moves,
 * where the raw body is validated by the engine before the engine ever sees
 * it. Infrastructure stores the value on the games row (the `config` jsonb
 * column, the `ai_mode` precedent generalized) so a rematch can inherit it
 * without the request naming it again.
 *
 * `seats` is the actual table size: for an engine whose `seats` is a range,
 * the queries layer passes the count of filled chairs (challenger + named
 * opponents) so the opening position is built for the table that exists.
 */
export interface InitialStateOptions {
  config?: unknown;
  seats?: number;
}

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
   * The wire schema for the HOST'S settings (map, mode, house rules) — the
   * second and only other game input a client may send, at challenge time.
   * Same contract as `moveSchema`: strict, engine-owned, and the ONLY
   * validator, so no route or query ever learns what a map is. An engine
   * without one declares no settings, and the challenge path refuses any
   * config sent to it — a host who asked for options must never silently get
   * defaults.
   */
  readonly configSchema?: z.ZodTypeAny;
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
   * one to reproduce a position exactly. The server calls this with no seed of
   * its own, so the engine mints one and KEEPS IT IN THE STATE — which is what
   * makes `moves` replayable over a deal nobody can re-derive.
   *
   * `options` carries the two session facts an engine may legitimately need
   * besides the seed (see InitialStateOptions): the host's VALIDATED config —
   * parsed by this engine's own `configSchema`, never the raw request body —
   * and the actual table size for kinds whose seating is a range. Engines
   * with neither a configSchema nor ranged seating take no notice of it; an
   * options-ignoring `initialState(seed?)` remains a valid implementation.
   */
  initialState(seed?: number, options?: InitialStateOptions): S;
  /**
   * How many seats the game fills. Two is the default and stays implicit for
   * the 1v1 kinds; Hokm's four-player table says 4. This is the registry's
   * answer to "how many opponents must a challenge name?" and "how many seats
   * does a view have to hydrate?" — so the queries layer sizes a party without
   * ever naming a kind. May also be a range (`{ min, max }`) for kinds the
   * host sizes at challenge time; consumers read it through `seatRangeOf`,
   * never with `?? 2`.
   */
  readonly seats?: number | SeatRange;
  /**
   * Menu gate for surfaces that OFFER games. Absent means "offer me" — an
   * engine registers server-complete the phase before its board exists, and
   * `uiPlayable: false` is how that engine stays challengeable through the
   * real routes (and testable end-to-end) without showing up as a menu item
   * that would draw an empty sheet. Board-surfaces render by kind and
   * register alongside their engine, so a playable kind never sets this.
   */
  readonly uiPlayable?: boolean;
  /**
   * Sheet posture for kinds whose board is a ROOM rather than a table: when
   * true, the full-size sheet drops its scrolling column (status line,
   * resign/rest buttons live inside or under the shell instead) and the board
   * fills the viewport — the game is the screen. Absent means the classic
   * scrollable sheet every other kind plays in. Purely presentational; the
   * routes, queries and cards never read it.
   */
  readonly fullscreen?: boolean;
  /**
   * Creation-time table settings, DECLARED by the engine so the start sheets
   * can render them without naming a kind (the `configSchema` companion: the
   * schema is the law the server enforces, these fields are the controls the
   * client draws — one source, two consumers). Optional; an engine without
   * the field simply has no settings panel anywhere it is offered. Values the
   * player leaves untouched are absent from the sent config, so the wire
   * carries only what the host actually chose.
   */
  readonly configFields?: readonly GameConfigField[];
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
  /**
   * Concede — as the KIND understands it. Absent for almost every kind: the
   * session layer's default resign ends the game and hands it to the other
   * side (`sideOf`), which is the right answer for any table of two sides.
   * An engine declares this when a seat's exit should NOT end the game — the
   * property-trading resign, where one of up-to-eight players going bankrupt
   * retires their assets and the table plays on. The returned verdict uses
   * the usual shape: `finished: false` for "the seat is out, continue", or
   * `finished: true` with a `winnerSeat` when the exit decided the game (the
   * classic case: only one player remained). The session layer treats the
   * continuing form exactly like a move's write — one CAS, fresh state, the
   * turn re-derived through `seatOf` — and the action is NOT recorded in the
   * state's move list, for the same reason today's resign is not: replay
   * covers move-driven games, and a concede is a session-layer event.
   */
  concede?(state: S, seat: Seat): ApplyResult<S>;
}

/* ── Creation-time settings vocabulary (see GameEngine.configFields) ─────── */

/** One choice inside a `select` field. */
export interface GameConfigOption {
  readonly value: string;
  readonly label: string;
  /** One line under the label — what this choice actually changes. */
  readonly blurb?: string;
  /**
   * The table shape this choice needs (engine-declared, next to the choice
   * that wants it): a minimum, a maximum, or an even-table requirement. The
   * start sheets disable a chip whose rule the current seat count cannot
   * satisfy — so the sheet cannot send a duel to a table of five — and the
   * challenge path strips a misfit choice before the wire, falling back to
   * the engine's default for the field. Absent = the choice fits any table
   * the kind seats (most of them do).
   */
  readonly seatRule?: { readonly min?: number; readonly max?: number; readonly even?: boolean };
}

/** A setting a host may touch before the game exists. */
export interface GameConfigField {
  /** Dot-path into the config object ("mode", "rules.startingMoney"). */
  readonly id: string;
  readonly label: string;
  /** One line under the label — what this knob does. */
  readonly blurb?: string;
  readonly kind: "select" | "stepper" | "toggle";
  /** select only. */
  readonly options?: readonly GameConfigOption[];
  /** stepper bounds; the field is omitted from the config until touched. */
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** What the engine falls back to when the field is left untouched. */
  readonly preset?: number | string | boolean;
}

/**
 * The erased form the registry, routes and queries layer speak. Callers pass
 * `unknown` moves (post-schema-parse) and `StateEnvelope` states (post-jsonb);
 * the bivariance note above is why that is sound and not a cast.
 */
export type AnyGameEngine = GameEngine<StateEnvelope, unknown>;
