import { z } from "zod";
import {
  GAME_STATE_VERSION,
  otherSeat,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/* ── THE RULES THIS IMPLEMENTS ───────────────────────────────────────────────
 * Backgammon, the oldest game in the library and the first one that ROLLS.
 * Both players see the whole board — there is no hidden information anywhere in
 * it — but nobody sees the dice before they are rolled, so the randomness has
 * to live in the same seed-and-state machinery Hokm and UNO use for their
 * deals. Everything below follows the published rules (the USBGF's "Rules of
 * Backgammon", which every write-up restates):
 *
 *   THE BOARD ── twenty-four points, and fifteen checkers each. Index 0 is
 *   seat 0's own 1-point, index 23 seat 1's, so BOTH players travel toward
 *   index 0 from their own point of view and the board is one array rather
 *   than two. A point holds a signed count: positive is seat 0's checkers,
 *   negative is seat 1's, zero is empty.
 *
 *   THE ROLL ── two dice, and a doubled roll is played FOUR times. The roll is
 *   automatic at the start of a turn and derived from the table's seed, so the
 *   same stored state always produces the same dice — a game nobody can
 *   re-deal is still a game that replays byte-for-byte from its moves.
 *
 *   A MOVE ── pick up one checker and put it down `die` points nearer your own
 *   home: seat 0 moves toward lower indexes, seat 1 toward higher ones. A point
 *   is BLOCKED while it holds two or more enemy checkers; landing on a point
 *   with exactly one enemy checker HITS it, and that checker goes to the bar.
 *   A player with checkers on the bar must enter them before moving anything
 *   else, and enters in the OPPONENT'S home board: a die of n enters on point
 *   n counted from the far edge (index 24 - n for seat 0, n - 1 for seat 1).
 *
 *   BEARING OFF ── only once all fifteen checkers are in your own home board
 *   (and none on the bar). A die bears off the checker whose distance is
 *   exactly its value; a die LARGER than a home point's distance bears off from
 *   the highest occupied point only, which is the published rule and the one
 *   players misremember.
 *
 *   USING THE DICE ── both numbers must be played if both CAN be played, and
 *   when only one of a pair can be played it must be the higher one. A third
 *   face of the clause: if the higher die CANNOT be played at all, the lower
 *   one may not be played either — the rule names the higher die, so a turn
 *   whose only physically possible move is the lower one is a turn with no
 *   legal move, and it passes. This engine enforces all three rather than
 *   leaving them to the honour system: a move that squanders a die is REFUSED,
 *   and a small search (`maxUsableDice`) is what knows the difference. It is
 *   the same search the board runs to grey out a die the server would not
 *   accept, so the hint and the judgment cannot disagree.
 *
 *   THE GAME ── the first player to bear off all fifteen wins. If the loser has
 *   borne off nothing the win is a GAMMON (two points), and if that loser also
 *   still has a checker on the bar or in the winner's home board it is a
 *   BACKGAMMON (three points). Otherwise it is a single point.
 *
 * ── FOUR DELIBERATE DECISIONS, AND WHY ───────────────────────────────────────
 * 1. NO DOUBLING CUBE. The cube is a staking negotiation — offer, take, drop,
 *    and a running match score — which is three more round-trips between two
 *    people who are trying to play a game in a chat, and nothing in this app
 *    keeps score across sessions anyway. One game per session, and the result
 *    carries the gammon/backgammon points so the margin of the win is still on
 *    the record.
 * 2. THE ROLL IS AUTOMATIC. A separate "roll" action would be a tap that can
 *    never be a mistake, and the No-Polling Rule means nothing is waiting on a
 *    clock — so the dice are rolled by the engine the moment a turn begins and
 *    the state always shows them.
 * 3. A MOVE IS ONE CHECKER, NOT ONE TURN. Up to four requests per turn, each
 *    one legal checker move, is what the existing board contract expects: one
 *    mutation per move, the same CAS, the same 409 when two views race. It also
 *    gives the board something honest to paint between dice, and it is why the
 *    dice-usage rules above had to be enforced per MOVE rather than per turn.
 * 4. A PLAYER WHO CANNOT MOVE PASSES, AND TWELVE PASSES IN A ROW IS A DRAW.
 *    A turn with no legal checker move is a real thing (a checker on the bar
 *    with every entry point covered, a stack behind an unbroken wall), and the
 *    published rules dispose of it in one sentence: the player loses the turn.
 *    Here that is a MOVE — `{action:"pass"}`, legal only while the player has
 *    nothing else to play — so the turn always advances by exactly one applied
 *    move, the board can say why it is offering nothing, and the opponent's
 *    view of whose turn it is never has to be inferred. Twelve in a row, with
 *    no checker moved in between by either seat, is a table neither player can
 *    ever move from again: that is declared a draw (backgammon has none
 *    normally) rather than a row that can never finish. A checker move resets
 *    the count, so one stuck player against a live opponent never triggers it.
 *
 * ── RANDOMNESS AND REPLAY ───────────────────────────────────────────────────
 * One seed, stored in the state, and every roll derived from it by the roll
 * counter (`mixSeed(seed, rolls)`), so nothing is ever re-rolled and
 * `initialState(seed)` folded over `moves` reproduces a table byte for byte.
 * `redact` sends the seed as null: the dice ALREADY ROLLED are public (they
 * were thrown in the open), but the seed is the key to every roll still to come.
 */

/** Twenty-four points, indexed from seat 0's own 1-point. */
export const BACKGAMMON_POINTS = 24;
/** `from` in a move: the bar. One number rather than a tagged union because
 *  the mover is already known, and a move body should read like the board. */
export const BACKGAMMON_BAR = 24;
/** Fifteen checkers each — the win condition, spelled once. */
export const BACKGAMMON_CHECKERS = 15;
/** Consecutive passes with no move played before the table is declared dead. */
export const BACKGAMMON_DEADLOCK_PASSES = 12;

export const backgammonMoveSchema = z
  .strictObject({
    action: z.enum(["play", "pass"]),
    /** 0-23 is a point; 24 is the bar. The destination is never sent — the
     *  engine computes it, so a client cannot disagree with the rules about
     *  where a checker lands. */
    from: z.number().int().min(0).max(BACKGAMMON_BAR).optional(),
    die: z.number().int().min(1).max(6).optional(),
  })
  .superRefine((move, ctx) => {
    if (move.action === "play" && (move.from === undefined || move.die === undefined)) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "playing needs a checker and a die" });
    }
    if (move.action === "pass" && (move.from !== undefined || move.die !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["action"], message: "passing carries nothing" });
    }
  });
export type BackgammonMove = z.infer<typeof backgammonMoveSchema>;

/** What just happened, in PUBLIC terms — the sentence the board can print. */
export type BackgammonEvent =
  | { kind: "roll"; seat: Seat; dice: number[] }
  | { kind: "move"; seat: Seat; from: number; to: number | null; die: number; hit: boolean; borneOff: boolean }
  | { kind: "pass"; seat: Seat; dice: number[] };

export type BackgammonResult = { winner: Seat | null; reason: string; points: number[] };

export type BackgammonState = StateEnvelope & {
  /** Narrowed from the envelope's open payload: a finished game always scores. */
  result: BackgammonResult | null;
  /**
   * The table's randomness in one number, and how many times it has been used.
   * The seed is a key to every roll still to come, so `redact` sends it as null.
   */
  seed: number | null;
  rolls: number;
  /**
   * The twenty-four points. A POSITIVE count is that many of seat 0's checkers;
   * a negative count is seat 1's. One signed array rather than two positive
   * ones because "who owns this point" is then a sign test, which is what every
   * rule below asks.
   */
  points: number[];
  /** Checkers on the bar, waiting to enter — [seat 0, seat 1]. */
  bar: [number, number];
  /** Checkers borne off — [seat 0, seat 1]. Fifteen of these ends the game. */
  off: [number, number];
  /** The dice still to be played this turn: two, or four after a double. */
  dice: number[];
  turn: Seat;
  /** Consecutive turns nobody could move; the deadlock guard (decision 4). */
  passed: number;
  lastEvent: BackgammonEvent | null;
  moves: BackgammonMove[];
};

/* ── Geometry: one board, two directions ─────────────────────────────────── */

/**
 * The bar and the off-count are PAIRS, one per seat, and `Seat` is 0-3 by
 * contract — the queries layer derives it from game_players, and every kind
 * that seats two only ever sees 0 and 1. These two helpers are the only places
 * that index a pair, so no rule below has to cast around a tuple type.
 */
function readPair(pair: readonly [number, number], seat: Seat): number {
  return seat === 0 ? pair[0] : pair[1];
}

function bump(pair: readonly [number, number], seat: Seat, delta: number): [number, number] {
  return seat === 0 ? [pair[0] + delta, pair[1]] : [pair[0], pair[1] + delta];
}

/** Seat 0's home board is points 0-5; seat 1's is 18-23. */
function isHome(index: number, seat: Seat): boolean {
  return seat === 0 ? index >= 0 && index <= 5 : index >= 18 && index <= 23;
}

/** The point a die enters from the bar: the opponent's home board. */
export function backgammonEntryPoint(die: number, seat: Seat): number {
  return seat === 0 ? BACKGAMMON_POINTS - die : die - 1;
}

/** How far a checker on `index` still has to travel to be borne off. */
function distance(index: number, seat: Seat): number {
  return seat === 0 ? index + 1 : BACKGAMMON_POINTS - index;
}

function ownCount(points: number[], index: number, seat: Seat): number {
  const count = points[index] ?? 0;
  return (seat === 0 ? count > 0 : count < 0) ? Math.abs(count) : 0;
}

function enemyCount(points: number[], index: number, seat: Seat): number {
  return ownCount(points, index, otherSeat(seat));
}

/* ── Randomness: one seed, every roll derived from it ─────────────────────── */

/** A small deterministic PRNG (mulberry32): one seed, one stream, every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The next roll's seed: derived from the table's, never re-rolled. */
function mixSeed(seed: number, roll: number): number {
  return (seed ^ Math.imul(roll + 1, 0x85ebca6b)) >>> 0;
}

/** A seed for a fresh table. The server mints it; the state keeps it. */
function randomSeed(): number {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0] >>> 0;
}

/**
 * Two dice — or four moves when they match. The doubling is the published
 * rule and it is why `dice` is an ARRAY of remaining moves rather than a pair:
 * a double is played four times, and the board's die chips simply list what is
 * left.
 */
export function rollDice(seed: number, roll: number): number[] {
  const rand = mulberry32(mixSeed(seed, roll));
  const a = 1 + Math.floor(rand() * 6);
  const b = 1 + Math.floor(rand() * 6);
  return a === b ? [a, a, a, a] : [a, b];
}

/* ── Position queries the board shares ────────────────────────────────────── */

/**
 * The facts a legality question needs — and therefore exactly what the client
 * can rebuild from a redacted view. The hint functions take THIS rather than a
 * whole state so nothing about the seed can leak into a decision.
 */
export type BackgammonPosition = Pick<BackgammonState, "points" | "bar" | "off" | "dice">;

/** A legal move: where it goes, and what it does when it lands. */
export type BackgammonStep = { from: number; die: number; to: number | null; hit: boolean; borneOff: boolean };

/** Can a single checker move with this die, ignoring every other consideration? */
function simpleStep(position: BackgammonPosition, seat: Seat, from: number, die: number): BackgammonStep | null {
  const { points, bar } = position;

  // The bar comes first, always: while a player has checkers on it they may
  // enter and do nothing else, and the entry is the opponent's home board.
  if (readPair(bar, seat) > 0) {
    if (from !== BACKGAMMON_BAR) return null;
    const to = backgammonEntryPoint(die, seat);
    if (enemyCount(points, to, seat) >= 2) return null;
    return { from, die, to, hit: enemyCount(points, to, seat) === 1, borneOff: false };
  }
  if (from === BACKGAMMON_BAR) return null;

  if (ownCount(points, from, seat) === 0) return null;
  const to = seat === 0 ? from - die : from + die;

  // Bearing off: legal only with every checker home. A die that lands exactly
  // on the edge bears off the checker under it; a LARGER die bears off from the
  // highest occupied point only — the rule players misremember, and the reason
  // this branch exists instead of "to < 0 means off".
  const home = isHome(from, seat);
  const overboard = seat === 0 ? to < 0 : to >= BACKGAMMON_POINTS;
  if (overboard) {
    if (!allCheckersHome(position, seat) || !home) return null;
    const gap = die - distance(from, seat);
    if (gap < 0) return null;
    if (gap > 0) {
      // Only the point nearest the edge may be borne off with a larger die.
      for (let i = 1; i <= 5; i++) {
        const farther = seat === 0 ? from + i : from - i;
        if (farther < 0 || farther > 23) break;
        if (!isHome(farther, seat)) break;
        if (ownCount(points, farther, seat) > 0 && distance(farther, seat) > distance(from, seat)) return null;
      }
    }
    return { from, die, to: null, hit: false, borneOff: true };
  }

  if (to < 0 || to > 23) return null;
  if (enemyCount(points, to, seat) >= 2) return null;
  return { from, die, to, hit: enemyCount(points, to, seat) === 1, borneOff: false };
}

/** Every checker is in the home board — the condition for bearing off at all. */
export function allCheckersHome(position: BackgammonPosition, seat: Seat): boolean {
  if (readPair(position.bar, seat) > 0) return false;
  for (let index = 0; index < BACKGAMMON_POINTS; index++) {
    if (ownCount(position.points, index, seat) > 0 && !isHome(index, seat)) return false;
  }
  return true;
}

/** Where a move lands, for a board that has to paint it before it is sent. */
export function backgammonStep(
  position: BackgammonPosition,
  seat: Seat,
  from: number,
  die: number
): BackgammonStep | null {
  return simpleStep(position, seat, from, die);
}

/** The position after one checker move. Pure: the input is never touched. */
function applyStep(position: BackgammonPosition, seat: Seat, step: BackgammonStep): BackgammonPosition {
  const points = [...position.points];
  const sign = seat === 0 ? 1 : -1;
  let bar = position.bar;
  let off = position.off;

  if (step.from === BACKGAMMON_BAR) bar = bump(bar, seat, -1);
  else points[step.from] -= sign;

  if (step.borneOff) {
    off = bump(off, seat, 1);
  } else {
    const to = step.to!;
    if (step.hit) {
      const victim = otherSeat(seat);
      bar = bump(bar, victim, 1);
      points[to] -= victim === 0 ? 1 : -1;
    }
    points[to] += sign;
  }

  return { points, bar, off, dice: position.dice };
}

function withoutDie(dice: number[], die: number): number[] {
  const at = dice.indexOf(die);
  return at < 0 ? dice : [...dice.slice(0, at), ...dice.slice(at + 1)];
}

/** The froms worth trying: the bar while it holds checkers, else own points. */
function sources(position: BackgammonPosition, seat: Seat): number[] {
  if (readPair(position.bar, seat) > 0) return [BACKGAMMON_BAR];
  const froms: number[] = [];
  for (let index = 0; index < BACKGAMMON_POINTS; index++) {
    if (ownCount(position.points, index, seat) > 0) froms.push(index);
  }
  return froms;
}

/** Any legal checker move at all with these dice. */
function hasAnyStep(position: BackgammonPosition, seat: Seat, dice: number[]): boolean {
  for (const die of new Set(dice)) {
    for (const from of sources(position, seat)) {
      if (simpleStep(position, seat, from, die)) return true;
    }
  }
  return false;
}

/**
 * How many dice of `dice` can be played in the best case — the number the
 * published dice-usage rules are stated in terms of ("use both if you can",
 * "if only one can be played it must be the higher").
 *
 * A depth-first search over the remaining dice with a memo, and it is bounded
 * twice over: the depth is the number of dice left (four at most), and it stops
 * the moment a full sequence is found, which is the answer in every ordinary
 * position. The search exists because the alternative — trusting the player to
 * use both dice — is a rule the server would not be enforcing.
 */
function maxUsableDice(
  position: BackgammonPosition,
  seat: Seat,
  dice: number[],
  memo: Map<string, number>
): number {
  if (dice.length === 0) return 0;
  const key = `${seat}|${dice.slice().sort().join("")}|${position.bar.join(",")}|${position.points.join(",")}`;
  const cached = memo.get(key);
  if (cached !== undefined) return cached;

  let best = 0;
  const froms = sources(position, seat);
  for (const die of new Set(dice)) {
    for (const from of froms) {
      const step = simpleStep(position, seat, from, die);
      if (!step) continue;
      const rest = withoutDie(dice, die);
      const used = 1 + maxUsableDice(applyStep(position, seat, step), seat, rest, memo);
      if (used > best) best = used;
      if (best === dice.length) {
        memo.set(key, best);
        return best;
      }
    }
  }
  memo.set(key, best);
  return best;
}

/**
 * The moves the server will accept from this position, for one seat. This is
 * the ONLY place dice-usage is decided, and the board paints exactly this list,
 * so a die the board offers is a die the server takes.
 */
export function backgammonLegalMoves(position: BackgammonPosition, seat: Seat): BackgammonStep[] {
  const { dice, off } = position;
  if (dice.length === 0) return [];
  const memo = new Map<string, number>();
  const best = maxUsableDice(position, seat, dice, memo);
  const pair = dice.length === 2 && dice[0] !== dice[1];
  const higher = pair ? Math.max(dice[0], dice[1]) : null;
  // "Use as many dice as you can" gets you every ordinary position: a move is
  // legal when it is part of a maximal sequence. The one thing it does NOT
  // imply is the published clause about a turn where just ONE die can be
  // played at all — there the higher one must be the one played. Both faces of
  // "it can't be done" live in this one flag, which is why it does not ask
  // whether the higher die happens to have a move: when the higher die does,
  // only it may be played (the lower would break the clause); when the higher
  // die has NO move, every move is still illegal and the turn belongs to the
  // pass — the lower die alone is never a die the turn belongs to. It is
  // deliberately not "never play the lower die first": with dice 6 and 2 and a
  // checker that can take either, playing the 2 first and the 6 after is a
  // legal turn, and there best is 2, so this clause never fires.
  const onlyHigherDie = best === 1 && higher !== null;

  const steps: BackgammonStep[] = [];
  const seen = new Set<string>();
  const push = (step: BackgammonStep) => {
    const key = `${step.from}/${step.die}`;
    if (seen.has(key)) return;
    seen.add(key);
    steps.push(step);
  };

  for (const die of new Set(dice)) {
    for (const from of sources(position, seat)) {
      const step = simpleStep(position, seat, from, die);
      if (!step) continue;
      // The move that bears off the LAST checker ends the game, so no rule
      // about the dice can speak against it — there is no turn left to play the
      // other die in. It is offered under every die that can make it, which is
      // also the honest answer to "which of these wins".
      if (step.borneOff && readPair(off, seat) + 1 === BACKGAMMON_CHECKERS) {
        push(step);
        continue;
      }
      if (onlyHigherDie && die !== higher) continue;
      // …and both may not be squandered: a move that leaves fewer dice playable
      // than the position allows is not a legal move.
      const rest = withoutDie(dice, die);
      const keep = 1 + maxUsableDice(applyStep(position, seat, step), seat, rest, memo);
      if (keep < best) continue;
      push(step);
    }
  }
  return steps;
}

/* ── The state ───────────────────────────────────────────────────────────── */

/**
 * The published starting position, expressed in the one array above: seat 0's
 * two checkers on the 24-point (index 23), five on their 13-point (index 12),
 * three on their 8-point (index 7) and five on their 6-point (index 5); seat 1
 * is the same shape mirrored.
 */
export function backgammonOpeningPoints(): number[] {
  const points = Array.from({ length: BACKGAMMON_POINTS }, () => 0);
  points[23] = 2;
  points[12] = 5;
  points[7] = 3;
  points[5] = 5;
  points[0] = -2;
  points[11] = -5;
  points[16] = -3;
  points[18] = -5;
  return points;
}

function readable(state: BackgammonState): boolean {
  return (
    state.v === GAME_STATE_VERSION &&
    Array.isArray(state.points) &&
    state.points.length === BACKGAMMON_POINTS &&
    state.points.every((count) => typeof count === "number" && Number.isInteger(count) && Math.abs(count) <= BACKGAMMON_CHECKERS) &&
    Array.isArray(state.bar) &&
    state.bar.length === 2 &&
    state.bar[0] >= 0 &&
    state.bar[1] >= 0 &&
    Array.isArray(state.off) &&
    state.off.length === 2 &&
    state.off[0] >= 0 &&
    state.off[1] >= 0 &&
    Array.isArray(state.dice) &&
    state.dice.length <= 4 &&
    state.dice.every((die) => Number.isInteger(die) && die >= 1 && die <= 6) &&
    (state.turn === 0 || state.turn === 1) &&
    total(state, 0) === BACKGAMMON_CHECKERS &&
    total(state, 1) === BACKGAMMON_CHECKERS
  );
}

/** Checkers of one seat accounted for: on the points, on the bar, borne off. */
function total(state: BackgammonState, seat: Seat): number {
  let count = readPair(state.bar, seat) + readPair(state.off, seat);
  for (let index = 0; index < BACKGAMMON_POINTS; index++) count += ownCount(state.points, index, seat);
  return count;
}

/** The result envelope for a game that ended. */
function finish(state: BackgammonState, winner: Seat, reason: string, points: number[]): ApplyResult<BackgammonState> {
  return {
    ok: true,
    state: { ...state, dice: [], result: { winner, reason, points } },
    finished: true,
    winnerSeat: winner,
    reason,
  };
}

/**
 * What the win is worth. A loser who has borne off nothing loses a gammon, and
 * one who is ALSO still on the bar or in the winner's home board loses a
 * backgammon — the triple, and the reason this is a function rather than a
 * constant.
 */
function verdictFor(state: BackgammonState, winner: Seat): { reason: string; points: number[] } {
  const loser = otherSeat(winner);
  const points = [0, 0];
  if (readPair(state.off, loser) > 0) {
    points[winner] = 1;
    return { reason: "single", points };
  }
  const trapped =
    readPair(state.bar, loser) > 0 ||
    state.points.some((_, index) => isHome(index, winner) && ownCount(state.points, index, loser) > 0);
  points[winner] = trapped ? 3 : 2;
  return { reason: trapped ? "backgammon" : "gammon", points };
}

/**
 * Begin a turn: roll, and hand the dice to the seat whose turn it is.
 *
 * There is no skipping here on purpose. A seat with nothing to play is not
 * worked around by the engine — it PASSES, as a move, and that is what keeps
 * `seatOf(state)` the plain truth about whose turn it is (see decision 4). The
 * seed is derived from the table's own and the roll counter, so nothing is
 * re-rolled and a state replays byte for byte.
 */
function rollFor(state: BackgammonState, seat: Seat, keepLastEvent = false): ApplyResult<BackgammonState> {
  if (state.seed === null) return { ok: false, reason: "invalid-move" };
  const rolls = state.rolls + 1;
  const dice = rollDice(state.seed, state.rolls);
  return {
    ok: true,
    state: {
      ...state,
      rolls,
      turn: seat,
      dice,
      // A roll normally IS the last thing that happened, and the board prints
      // it. The exception is a roll that follows a PASS: there the pass is what
      // explains why the turn moved, and the new dice are on the table anyway.
      lastEvent: keepLastEvent && state.lastEvent ? state.lastEvent : { kind: "roll", seat, dice },
    },
    finished: false,
    winnerSeat: null,
  };
}

/* ── The engine ──────────────────────────────────────────────────────────── */

export const backgammon: GameEngine<BackgammonState, BackgammonMove> = {
  kind: "backgammon",
  label: "Backgammon",
  icon: "🎲",
  moveSchema: backgammonMoveSchema,
  /** A long game with every move recorded: ~20 KB, ceiling 64. */
  maxStateBytes: 65_536,

  initialState(seed = randomSeed()): BackgammonState {
    const opening: BackgammonState = {
      v: GAME_STATE_VERSION,
      result: null,
      seed,
      rolls: 0,
      points: backgammonOpeningPoints(),
      bar: [0, 0],
      off: [0, 0],
      dice: [],
      turn: 0,
      passed: 0,
      lastEvent: null,
      moves: [],
    };
    const begun = rollFor(opening, 0);
    if (!begun.ok) throw new Error("backgammon: the opening roll could not be made");
    return begun.state;
  },

  seatOf(state) {
    return state.result ? null : state.turn;
  },

  /**
   * Perfect information with one secret: the dice already thrown are public,
   * the seed that decides the ones still to come is not. Blanking it is the
   * whole of the redaction — and it is why `redact` exists even for a game
   * where both players see every checker.
   */
  redact(state) {
    return { ...state, seed: null };
  },

  applyMove(state, move, seat): ApplyResult<BackgammonState> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== state.turn) return { ok: false, reason: "not-your-turn" };
    if (!readable(state)) return { ok: false, reason: "invalid-move" };
    if (state.dice.length === 0) return { ok: false, reason: "invalid-move" };
    const legal = backgammonLegalMoves(state, seat);

    /* ── the pass: legal ONLY while there is nothing else to play ─────────── */
    if (move.action === "pass") {
      if (legal.length > 0) return { ok: false, reason: "invalid-move" };
      const passed = state.passed + 1;
      const next: BackgammonState = {
        ...state,
        dice: [],
        passed,
        lastEvent: { kind: "pass", seat, dice: state.dice },
        moves: [...state.moves, move],
      };
      // Twelve turns in a row with no checker moved: neither player can ever
      // move again, and the row would otherwise sit here forever.
      if (passed >= BACKGAMMON_DEADLOCK_PASSES) {
        return {
          ok: true,
          state: { ...next, result: { winner: null, reason: "deadlock", points: [0, 0] } },
          finished: true,
          winnerSeat: null,
          reason: "deadlock",
        };
      }
      return rollFor(next, otherSeat(seat), true);
    }

    /* ── playing a checker ─────────────────────────────────────────────────── */
    if (move.from === undefined || move.die === undefined) return { ok: false, reason: "invalid-move" };
    if (!state.dice.includes(move.die)) return { ok: false, reason: "invalid-move" };
    const step = legal.find((candidate) => candidate.from === move.from && candidate.die === move.die);
    if (!step) return { ok: false, reason: "invalid-move" };

    const moved: BackgammonState = {
      ...state,
      ...applyStep(state, seat, step),
      // A checker moved, so the table is alive: the pass run is over.
      passed: 0,
      lastEvent: {
        kind: "move",
        seat,
        from: step.from,
        to: step.to,
        die: step.die,
        hit: step.hit,
        borneOff: step.borneOff,
      },
      moves: [...state.moves, move],
    };

    // Bearing off the fifteenth checker ends the game — and what the win is
    // worth is decided from the position the loser is left in.
    if (readPair(moved.off, seat) === BACKGAMMON_CHECKERS) {
      const verdict = verdictFor(moved, seat);
      return finish(moved, seat, verdict.reason, verdict.points);
    }

    const dice = withoutDie(state.dice, step.die);
    if (dice.length === 0 || !hasAnyStep({ ...moved, dice }, seat, dice)) {
      return rollFor({ ...moved, dice: [] }, otherSeat(seat));
    }
    return {
      ok: true,
      state: { ...moved, dice },
      finished: false,
      winnerSeat: null,
    };
  },
};
