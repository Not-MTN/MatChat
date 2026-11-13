import { z } from "zod";
import {
  GAME_STATE_VERSION,
  type ApplyResult,
  type GameEngine,
  type GameResultPayload,
  type Seat,
  type StateEnvelope,
} from "../types";
import { mapFor } from "./maps";
import {
  estatesConfigSchema,
  resolveEstatesRules,
  ESTATES_MODES,
  ESTATES_MODE_LABEL,
  ESTATES_MODE_BLURB,
  type EstatesConfig,
  type EstatesMode,
} from "./rules";
import type { EstatesCardEffect, EstatesMap, EstatesRules } from "./types";

/**
 * MatChat Estates — the engine.
 *
 * Phase 2 of the property-trading game (docs/MONOPOLY_AUDIT.md, phase 2):
 * ENGINE CORE — the state shape, the move language, and every mechanic that
 * touches movement, money and deeds:
 *
 *   movement with salary and the Departure landing bonus · doubles (third
 *   straight = Lockup) · the speed roll (three dice, triplet = extra turn —
 *   MatChat's original variant) · purchase and the BUY/PASS offer · the
 *   sequential auction WHEN the rules call for one (a declined deed must never
 *   quietly go back to the bank on a table where "auctions: on" is written on
 *   the card, so the auction sits in the CORE, not in next phase's list) ·
 *   rent for deeds, completed groups, rails and utilities · taxes, and the
 *   Fountain Rest jackpot when the rules fill it · the Lockup (visits, officer,
 *   doubles-three, the fine, the keepable key's SLOT — its only sources are
 *   cards, which are phase 3) · bankruptcy with creditor settlement,
 *   elimination order, marathon and first-bankruptcy endings, team-sides in
 *   the winner check · the log ring · `concede` at a table that plays on.
 *
 * Deliberately NOT here (phase 3 & 7, by the same phase plan): the cards
 * engine (draw wells log a `draw` event and pass — the maps already speak the
 * full effect language, the interpreter is next), buildings and mortgages
 * (deed rows carry `houses`/`mortgaged` from the start so phase 3 adds only
 * moves), trading, and the teams2v2 transfers (its VICTORY side already works
 * here, because every side question routes through `sideOf`).
 *
 * ── RANDOMNESS AND REPLAY ───────────────────────────────────────────────────
 * Same contract as backgammon: one seed stored in the state, every roll
 * derived from it by the roll counter, `redact` sends the seed as null. Dice
 * already thrown are public; the seed is the key to every roll still to come.
 * `moves` folded over `initialState(seed, { config, seats })` reproduces the
 * state byte-for-byte — the soak in verify §66 asserts exactly that.
 *
 * ── THE TURN IS WHOEVER MUST ACT ───────────────────────────────────────────
 * The session layer's move CAS is keyed on `turn_user_id` — one writer at a
 * time, always the seat `seatOf` names. Auctions and (in phase 3) trades fit
 * this contract by making the SUBPHASE's actor the turn: during an auction
 * `seatOf` walks the remaining bidders in table order; the interrupted turn
 * resumes when the subphase resolves. One move = one roll (or one bid, one
 * fold, one decision), which keeps the JSON merge log honest and the 409
 * races identical to every other kind.
 *
 * ── ONE DELIBERATE COST OF SCOPE ────────────────────────────────────────────
 * With mortgages and building-sells still unbuilt there is no liquidity
 * channel: a player who cannot cover a charge is eliminated immediately, by
 * rule, rather than after a fire sale. Quick/Speed/FFA presets (deeper purses,
 * first-bankruptcy endings) exist precisely so real games stay fun against
 * that boundary until phase 3; the marathon purist's Classic is the extreme
 * case and plays correctly, just harshly.
 */

/* ── Constants ───────────────────────────────────────────────────────────── */

/** The log ring's depth: the table's recent memory, not its minutes. */
export const ESTATES_LOG_RING = 60;
/** A seeds-and-state contract: a full game must stay far under the 128 KB audit budget. */
export const ESTATES_MAX_STATE_BYTES = 96 * 1024;

/* ── Randomness: one seed, every roll derived from it ────────────────────── */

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

/**
 * A 32-bit avalanche (MurmurHash3's finalizer). Every input bit reaches every
 * output bit — the property the cast below is built on, and the reason a
 * single changed coordinate (this cast, this die) lands nowhere near the other.
 */
function avalanche32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * ONE DIE'S SEED — the cast's honesty contract, in one place.
 *
 * A cast is addressed by three coordinates: the table's seed, which cast of
 * the table this is, and which die inside that cast. All three are folded
 * through the avalanche above, so:
 *
 *   • the two (or three) dice of one cast draw from SEPARATE streams — the
 *     second die is not the next draw off the first's, which is the cheapest
 *     way a "random" pair can look scripted;
 *   • consecutive casts share no stream either, so a table cannot walk a
 *     pattern (and two tables seeded a moment apart cannot walk one together);
 *   • the same (seed, cast, die) always resolves to the same face, which is
 *     what makes a game replay byte-for-byte (the engine contract).
 *
 * It is exported because the verify harness pins the fairness properties of
 * THIS function rather than re-deriving them from a cast.
 */
export function estatesDieSeed(seed: number, roll: number, die: number): number {
  const table = avalanche32((seed ^ 0x9e3779b9) >>> 0);
  const cast = avalanche32(Math.imul(roll + 1, 0x85ebca6b) >>> 0);
  const slot = avalanche32(Math.imul(die + 1, 0xc2b2ae35) >>> 0);
  return avalanche32((table ^ cast ^ Math.imul(slot, 0x27d4eb2f)) >>> 0);
}

/** A seed for a fresh table. The server mints it; the state keeps it. */
function randomSeed(): number {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0] >>> 0;
}

/**
 * One cast of the dice: two under the classic roll, three under the speed
 * roll. The CAST is derived from (seed, rolls) so nothing is ever re-rolled;
 * what the table does with a cast is rules, not randomness.
 *
 * Fairness, in full (docs/MONOPOLY_AUDIT.md §dice): each die is its own
 * avalanche-mixed stream (see `estatesDieSeed`), each stream is warmed one
 * draw before it speaks, and the face is `1 + floor(u × 6)` over a uniform
 * 32-bit draw — the modulo bias of that mapping is ~2 × 10⁻¹⁰ against a fair
 * die, i.e. below the resolution of any game. The verify harness pins the
 * three properties a player actually cares about: a flat face distribution,
 * the published doubles rate, and consecutive casts that repeat neither the
 * total nor the pair beyond chance.
 */
export function estatesDice(seed: number, roll: number, count: 2 | 3): number[] {
  return Array.from({ length: count }, (_, die) => {
    const rand = mulberry32(estatesDieSeed(seed, roll, die));
    // One warm-up draw: it costs nothing and it means the first face the
    // table ever sees is never the raw first output of a freshly mixed state.
    rand();
    return 1 + Math.floor(rand() * 6);
  });
}

/**
 * One deck's live order, Fisher-Yates from (seed, deck, reshuffle). The deck id
 * rides the mix — two decks with the same length never walk in step, and the
 * same (table-seed, deck, reshuffle) always produces the same pile, which is
 * what replay asks of it.
 */
export function estatesShuffle(seed: number, deckId: string, reshuffles: number, count: number): number[] {
  let key = reshuffles * 0x9e3779b1;
  for (let i = 0; i < deckId.length; i++) key = Math.imul(key ^ deckId.charCodeAt(i), 0x85ebca6b);
  const rand = mulberry32(mixSeed(seed, key >>> 0));
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** One deck's pile at the table's creation; later reshuffles are cut from the same cloth. */
function freshDeck(seed: number, deckId: string, count: number): { order: number[]; reshuffles: number } {
  return { order: estatesShuffle(seed, deckId, 0, count), reshuffles: 0 };
}

/* ── The state ───────────────────────────────────────────────────────────── */

/**
 * Where one turn is inside its lifecycle. `decide` is the decision a turn
 * opens with (roll — or, in the Lockup, a choice of how to leave it); `offer`
 * is the buy-or-pass moment of an unowned landing; `auction` is the rotating
 * bid-or-fold subphase whose current bidder IS the actor; `end` is the turn
 * fully resolved, waiting only to be handed on. Whether the landing leaves an
 * EXTRA roll pending (a double) rides on the offer/auction phases so the
 * subphase's end knows which conclusion to resume.
 */
/**
 * The pieces an open trade carries. `give` is what the PROPOSER hands over,
 * `take` what they ask back; either side may be money, deeds, Lockup keys or
 * nothing at all (a gift is a legal trade; an EMPTY trade is not — nothing
 * changes hands, so nothing should change state).
 */
export interface EstatesTrade {
  by: Seat;
  to: Seat;
  giveMoney: number;
  giveSpaces: number[];
  giveKeys: number;
  takeMoney: number;
  takeSpaces: number[];
  takeKeys: number;
}

/**
 * Effects a card could not finish before a payment interrupted it. Debt
 * settlement resumes the queue, so a multi-effect card never silently merges
 * into the next turn. (Every deck that ships today has exactly one effect per
 * card; the queue is the engine keeping the LANGUAGE honest, not the deck.)
 */
export interface EstatesCardQueue {
  effects: import("./types").EstatesCardEffect[];
  /** Which deck the remainder belongs to — for the log's voice. */
  deck: string;
  cardId: string;
  extra: boolean;
  /**
   * A pass-the-hat payout interrupted mid-table: these recipients are still
   * owed `amount` each, in order. (Collect-from-all cards collect from
   * bystanders' purses, never from a subphase, so only payouts suspend here.)
   */
  payEach?: { amount: number; recipients: Seat[] };
}

/** The whole turn-flow as it stood before a trade laid its question on it. */
export type EstatesPhaseBase =
  | { t: "decide" }
  | { t: "offer"; space: number; extra: boolean }
  | {
      t: "auction";
      space: number;
      /** Remaining bidders, in table order; the cursor walks it. */
      bidders: Seat[];
      cursor: number;
      topBid: number;
      topBidder: Seat | null;
      extra: boolean;
    }
  /** A charge the turner cannot cover from cash but CAN cover by liquidating. */
  | {
      t: "debt";
      amount: number;
      creditor: Seat | null;
      /** Where the interrupted turn returns once the charge is settled. */
      resume: "decide" | "end";
      /** Card effects queued behind the settlement, if any. */
      queue?: EstatesCardQueue;
    }
  | { t: "end" };

export type EstatesPhase =
  | EstatesPhaseBase
  /** A trade on the table; the recipient holds the floor until they answer. */
  | { t: "trade"; offer: EstatesTrade; resume: EstatesPhaseBase };

export interface EstatesPlayer {
  cash: number;
  position: number;
  /** Inside the Lockup right now. */
  inJail: boolean;
  /** Failed doubles attempts already spent during THIS stay. */
  jailAttempts: number;
  /** Keepable Lockup keys held. No source exists until the cards engine — phase 3. */
  jailFreeCards: number;
  eliminated: boolean;
}

/** One ownable space's live record, index-aligned with the map's `spaces`. */
export interface EstatesDeed {
  owner: Seat | null;
  /** 0–4 houses; 5 is the hotel. Unreachable until phase 3's build moves. */
  houses: 0 | 1 | 2 | 3 | 4 | 5;
  /** The lien flag. Unreachable until phase 3 — rent already honors it. */
  mortgaged: boolean;
}

/**
 * The log ring's vocabulary — structured, not prose, so the UI renders it in
 * its own voice and the harness can pin events by kind rather than by string.
 * `n` is a never-repeating sequence number; the ring keeps the last
 * ESTATES_LOG_RING entries.
 */
export type EstatesLogKind =
  | "start"
  | "roll"
  | "salary"
  | "land"
  | "buy"
  | "pass"
  | "auction-open"
  | "bid"
  | "fold"
  | "auction-sold"
  | "auction-dead"
  | "rent"
  | "tax"
  | "jackpot"
  | "jail"
  | "fine"
  | "key"
  | "draw"
  | "card"
  | "build"
  | "sell"
  | "mortgage"
  | "redeem"
  | "trade-open"
  | "trade"
  | "trade-no"
  | "debt"
  | "settle"
  | "bankrupt"
  | "concede"
  | "over";

export interface EstatesLogEvent {
  n: number;
  kind: EstatesLogKind;
  /** The seat the event is ABOUT (null for table-level events). */
  seat: Seat | null;
  /** The second party — creditor, buyer, opponent — when one exists. */
  other?: Seat | null;
  /** Money moved, when it moved (positive toward the event's seat). */
  amount?: number;
  /** Space index involved, when one is. */
  space?: number;
  dice?: number[];
  /** The card a "card" event played, as its stable id. */
  card?: string;
  /** Which deck it came from ("fortune", "folk", …). */
  deck?: string;
}

/** What the result envelope says for estates — narrowing the open payload. */
export type EstatesResult = GameResultPayload & {
  /** Final ranking, richest first (last-standing winner first in a marathon). */
  order: Seat[];
  /** Net worth per seat at the moment the game ended. */
  wealth: number[];
  /** Elimination order, earliest first. */
  fell: Seat[];
};

export type EstatesState = StateEnvelope & {
  /** Narrowed from the envelope's open payload: every finish ranks the table. */
  result: EstatesResult | null;
  /** The table's randomness in one number; `redact` sends it as null. */
  seed: number | null;
  /** How many casts have been thrown — the seed's counter. */
  rolls: number;
  /**
   * How many turns have been HANDED ON since the opening — the round counter
   * of the rules' `roundLimit`, and the board's "Round 4 of 20". Zero reads as
   * the first round, so the number a viewer sees is floor(turns / seats) + 1.
   */
  turns: number;
  turn: Seat;
  phase: EstatesPhase;
  /** Consecutive doubles by the current turner; the third sends them to the Lockup. */
  doubles: number;
  /** The most recent cast (public — it was thrown in the open). */
  lastRoll: number[] | null;
  /** The table size this state was built for. */
  seats: number;
  /** The resolved law of this table (mode preset + host overrides). */
  rules: EstatesRules;
  /** Which map registry entry this board plays on — the engine reads content, never embeds it. */
  map: string;
  players: EstatesPlayer[];
  /** Index-aligned with the map's spaces; null where a space is not a deed. */
  deeds: Array<EstatesDeed | null>;
  /** The Fountain Rest pot (fills only under the jackpot rule). */
  pot: number;
  /**
   * Per-deck live order: the INDEXES of cards not yet drawn, front first, and
   * how many times the discard has been shuffled back in (the seed's counter,
   * like UNO's). The order is the table's future — `redact` blanks it and
   * stamps the public count instead.
   */
  decks: Record<string, { order: number[]; reshuffles: number }>;
  /** Public counts stamped on by `redact`; the rules never read them. */
  /** Elimination order, earliest first. */
  fell: Seat[];
  log: EstatesLogEvent[];
  /** The next log sequence number — survives the ring's trimming. */
  logSeq: number;
  moves: EstatesMove[];
};

/* ── The move language ───────────────────────────────────────────────────── */

/**
 * Every move a player may send. Strict objects, known verbs, and nothing
 * derivable by the engine (no "move me 7 spaces" — the dice move you, the
 * engine prices the landing; a client that could name its destination could
 * skip the Lockup).
 */
export const estatesMoveSchema = z.discriminatedUnion("action", [
  /** Cast the dice — or, in the Lockup, try for doubles. */
  z.strictObject({ action: z.literal("roll") }),
  /** Pay the Lockup fine and move normally this turn. */
  z.strictObject({ action: z.literal("pay-fine") }),
  /** Spend a keepable Lockup key ("Get out of jail free"). */
  z.strictObject({ action: z.literal("use-key") }),
  /** Take the unowned space you just landed on at its listed price. */
  z.strictObject({ action: z.literal("buy") }),
  /** Decline it — to auction when the rules demand one, to the bank otherwise. */
  z.strictObject({ action: z.literal("pass") }),
  /** Raise the auction. `amount` must beat the standing bid and fit your purse. */
  z.strictObject({ action: z.literal("bid"), amount: z.number().int().min(1) }),
  /** Leave the auction for good. */
  z.strictObject({ action: z.literal("fold") }),
  /** Raise a building on a deed of a group you complete (even-build when the rules say so). */
  z.strictObject({ action: z.literal("build"), space: z.number().int().min(0).max(39) }),
  /** Sell a building back to the bank at half its cost (hotels become four houses). */
  z.strictObject({ action: z.literal("sell"), space: z.number().int().min(0).max(39) }),
  /** Take the bank's mortgage on a building-free deed. */
  z.strictObject({ action: z.literal("mortgage"), space: z.number().int().min(0).max(39) }),
  /** Lift a mortgage for its face value plus ten percent. */
  z.strictObject({ action: z.literal("redeem"), space: z.number().int().min(0).max(39) }),
  /** Put an offer on the table; the named player holds the floor until they answer. */
  z.strictObject({
    action: z.literal("trade-offer"),
    to: z.number().int().min(0).max(7),
    giveMoney: z.number().int().min(0).max(10_000_000).optional(),
    giveSpaces: z.array(z.number().int().min(0).max(39)).max(40).optional(),
    giveKeys: z.number().int().min(0).max(8).optional(),
    takeMoney: z.number().int().min(0).max(10_000_000).optional(),
    takeSpaces: z.array(z.number().int().min(0).max(39)).max(40).optional(),
    takeKeys: z.number().int().min(0).max(8).optional(),
  }),
  /** Answer the offer on the table. */
  z.strictObject({ action: z.literal("trade-answer"), accept: z.boolean() }),
  /** Hand the turn on — legal only when the turn has nothing left pending. */
  z.strictObject({ action: z.literal("end") }),
]);
export type EstatesMove = z.infer<typeof estatesMoveSchema>;

/* ── Small pure helpers (the rules both engine and hints read) ───────────── */

function mapOf(state: EstatesState): EstatesMap {
  const map = mapFor(state.map);
  if (!map) throw new Error(`estates state references unregistered map "${state.map}"`);
  return map;
}

/** The next non-eliminated seat after `seat`, or null when nobody follows. */
function nextLive(players: EstatesPlayer[], seat: Seat): Seat | null {
  for (let step = 1; step < players.length; step++) {
    const cand = ((seat + step) % players.length) as Seat;
    if (!players[cand]!.eliminated) return cand;
  }
  return null;
}

function liveSeats(state: EstatesState): Seat[] {
  return state.players.map((p, s) => (p.eliminated ? null : (s as Seat))).filter((s): s is Seat => s !== null);
}

/** OWNERSHIP breadth for rails: how many rails one seat holds. */
function railsOwned(state: EstatesState, map: EstatesMap, seat: Seat): number {
  let n = 0;
  for (let i = 0; i < map.spaces.length; i++) {
    if (map.spaces[i]!.kind === "rail" && state.deeds[i]?.owner === seat) n++;
  }
  return n;
}

function utilitiesOwned(state: EstatesState, map: EstatesMap, seat: Seat): number {
  let n = 0;
  for (let i = 0; i < map.spaces.length; i++) {
    if (map.spaces[i]!.kind === "utility" && state.deeds[i]?.owner === seat) n++;
  }
  return n;
}

/** Every deed of a group held by one owner, none mortgaged: the double-rent sight. */
function ownsGroup(state: EstatesState, map: EstatesMap, group: string, seat: Seat): boolean {
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    if (space.kind !== "property" || space.group !== group) continue;
    const deed = state.deeds[i];
    if (!deed || deed.owner !== seat || deed.mortgaged) return false;
  }
  return true;
}

/**
 * The rent one landing extracts — the pure arithmetic both the resolver and
 * the hints share, so what the UI quotes is what the engine will charge.
 * `diceTotal` feeds utilities (one or two owned × the map's multipliers).
 */
export function estatesRentDue(
  state: EstatesState,
  spaceIndex: number,
  diceTotal: number
): number {
  const map = mapOf(state);
  const space = map.spaces[spaceIndex];
  const deed = state.deeds[spaceIndex];
  if (!space || !deed || deed.owner === null || deed.mortgaged) return 0;
  if (space.kind === "property") {
    const rung = space.rent[deed.houses];
    return deed.houses === 0 && ownsGroup(state, map, space.group, deed.owner) ? rung * 2 : rung;
  }
  if (space.kind === "rail") {
    const owned = Math.min(4, Math.max(1, railsOwned(state, map, deed.owner)));
    return space.rent[owned - 1]!;
  }
  if (space.kind === "utility") {
    const dual = utilitiesOwned(state, map, deed.owner) >= 2;
    return diceTotal * map.economy.utilityMultipliers[dual ? 1 : 0]!;
  }
  return 0;
}

/** Net worth for rankings: purse plus listed prices plus sunk building costs. */
export function estatesNetWorth(state: EstatesState, seat: Seat): number {
  const map = mapOf(state);
  let worth = state.players[seat]?.cash ?? 0;
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    const deed = state.deeds[i];
    if (!deed || deed.owner !== seat || deed.mortgaged) continue;
    if (space.kind === "property") worth += space.price + deed.houses * space.houseCost;
    if (space.kind === "rail" || space.kind === "utility") worth += space.price;
  }
  return worth;
}

/* ── The log ring ────────────────────────────────────────────────────────── */

function logged(state: EstatesState, event: Omit<EstatesLogEvent, "n">): EstatesState {
  const entry: EstatesLogEvent = { n: state.logSeq + 1, ...event };
  const log = [...state.log, entry];
  return {
    ...state,
    log: log.length > ESTATES_LOG_RING ? log.slice(log.length - ESTATES_LOG_RING) : log,
    logSeq: entry.n,
  };
}

/* ── Money, and the end of a purse ───────────────────────────────────────── */

/**
 * Move money from one seat to another seat, to the bank, or to the pot —
 * the ONLY place cash fields change hands. A seat that cannot cover a charge
 * does not go negative: it goes BANKRUPT here, its estate settled by rule
 * (creditor takes the purse and the deeds, buildings returned to the bank;
 * with no creditor the portfolio reverts to the bank whole), and if that was
 * the first bankruptcy of a mode that ends on one — or the bankruptcy that
 * leaves a single side standing — the game finishes ranked, here.
 *
 * Returns the successor state; the caller only continues turn-flow.
 */
/** What the bank pays for a deed on mortgage: half its listed price, like the founding rules. */
export function estatesMortgageValue(map: EstatesMap, spaceIndex: number): number {
  const space = map.spaces[spaceIndex]!;
  return "price" in space ? Math.floor(space.price / 2) : 0;
}

/** What the bank pays for a building sold back: half its cost. */
function estateSaleValue(map: EstatesMap, spaceIndex: number, houses: number): number {
  const space = map.spaces[spaceIndex]!;
  return space.kind === "property" ? Math.floor((space.houseCost * houses) / 2) : 0;
}

/**
 * The MOST a seat can raise without trading: purse plus every mortgage it can
 * still take plus every building it can still sell. A charge above this is
 * bankruptcy, full stop; a charge inside it is a moment with the bank — the
 * debt subphase — not an ending.
 */
export function estatesLiquidationValue(state: EstatesState, seat: Seat): number {
  const map = mapOf(state);
  let value = state.players[seat]?.cash ?? 0;
  for (let i = 0; i < state.deeds.length; i++) {
    const deed = state.deeds[i];
    if (!deed || deed.owner !== seat) continue;
    value += estateSaleValue(map, i, deed.houses);
    if (!deed.mortgaged) value += estatesMortgageValue(map, i);
  }
  return value;
}

/**
 * The one channel through which cash leaves a purse for a charge. Insolvency
 * used to mean instant elimination; with mortgages and building-sales real
 * (phase 3), insolvency now asks a finer question first: CAN the turner
 * liquidate their way out? Full liquidity short of the charge still means
 * bankruptcy (same settlement as before); liquidity that covers it opens the
 * DEBT subphase instead — a held floor on which only liquidating moves are
 * legal until the charge is settled. Payments by players who do NOT hold the
 * floor (a pay-the-table card landing on bystanders) stay sharp: cover it
 * from cash or fall, there is no subphase for someone else's turn.
 * `options.resume` is where the interrupted flow continues after settlement;
 * `options.noDebt` is the internal channel for the settlement itself.
 */
export function estatesPay(
  state: EstatesState,
  debtor: Seat,
  amount: number,
  creditor: Seat | null,
  options?: { resume?: "decide" | "end"; noDebt?: boolean }
): EstatesState {
  let next: EstatesState = state;

  if (state.players[debtor]!.cash >= amount) {
    const players = next.players.map((p, s) =>
      s === debtor
        ? { ...p, cash: p.cash - amount }
        : creditor !== null && s === creditor
          ? { ...p, cash: p.cash + amount }
          : p
    );
    next = { ...next, players };
    if (creditor === null && state.rules.freeParkingJackpot) next = { ...next, pot: next.pot + amount };
    return next;
  }

  /* ── short of cash: a moment with the bank, or the end of the purse ── */
  if (!options?.noDebt && next.result === null && next.turn === debtor && next.phase.t !== "debt") {
    if (estatesLiquidationValue(next, debtor) >= amount) {
      next = { ...next, phase: { t: "debt", amount, creditor, resume: options?.resume ?? "end" } };
      return logged(next, { kind: "debt", seat: debtor, other: creditor, amount });
    }
  }

  /* ── bankruptcy: partial cash to the creditor, portfolio by the rules ── */
  const purse = next.players[debtor]!.cash;
  const players = next.players.map((p, s) => {
    if (s === debtor) return { ...p, cash: 0, inJail: false, jailAttempts: 0, jailFreeCards: 0, eliminated: true };
    if (creditor !== null && s === creditor) return { ...p, cash: p.cash + purse };
    return p;
  });
  const deeds = next.deeds.map((deed, i) => {
    if (!deed || deed.owner !== debtor) return deed;
    // Buildings die with their owner — the bank resells land, not lumber.
    // Bankrupt-to-seat keeps liens; bankrupt-to-bank wipes the slate.
    return creditor !== null ? { ...deed, owner: creditor, houses: 0 as const } : { owner: null, houses: 0 as const, mortgaged: false };
    void i;
  });
  next = {
    ...next,
    players,
    deeds,
    fell: [...next.fell, debtor],
    pot:
      creditor === null && state.rules.freeParkingJackpot
        ? next.pot + purse
        : next.pot,
  };
  next = logged(next, { kind: "bankrupt", seat: debtor, other: creditor, amount: purse });

  /* Does this finish the table? First bankruptcy under the short rule, or a
   * single side left standing — both answered through sideOf, never inline. */
  const live = liveSeats(next);
  const sides = new Set(live.map((s) => estates.sideOf!(next, s)));
  if (next.rules.endOnFirstBankruptcy && next.fell.length === 1) {
    return finish(next, "bankruptcy");
  }
  if (sides.size <= 1) {
    return finish(next, "last-standing");
  }
  return next;
}

/**
 * One liquidation action (or a settled trade) later: can the debtor pay now?
 * Covered — the charge moves, the pot swells if the table fills it, the
 * interrupted flow resumes (and a queued card finishes speaking). Ran dry of
 * everything worth selling — the purse was a promise, not a fund: the fall
 * happens here instead.
 */
function trySettleDebt(state: EstatesState): EstatesState {
  if (state.phase.t !== "debt" || state.result) return state;
  const debtor = state.turn;
  const { amount, creditor, resume, queue } = state.phase;
  const player = state.players[debtor]!;
  if (player.cash >= amount) {
    let next: EstatesState = logged({ ...state, phase: { t: resume } }, { kind: "settle", seat: debtor, other: creditor, amount });
    next = estatesPay(next, debtor, amount, creditor, { noDebt: true });
    if (next.result) return next;
    if (queue) {
      if (queue.payEach && queue.payEach.recipients.length > 0) {
        const [recipient, ...rest] = queue.payEach.recipients;
        const after = estatesPay(next, debtor, queue.payEach.amount, recipient!, { resume });
        if (after.phase.t === "debt") {
          return {
            ...after,
            phase: { ...(after.phase as Extract<EstatesPhase, { t: "debt" }>), queue: { ...queue, payEach: { amount: queue.payEach.amount, recipients: rest } } },
          };
        }
        if (rest.length > 0) {
          return applyCardEffects(after, debtor, queue.deck, queue.cardId, [{ type: "money-each-player", amount: -queue.payEach.amount }], queue.extra, rest);
        }
        if (queue.effects.length > 0) return applyCardEffects(after, debtor, queue.deck, queue.cardId, queue.effects, queue.extra);
        return after;
      }
      if (queue.effects.length > 0) {
        return applyCardEffects(next, debtor, queue.deck, queue.cardId, queue.effects, queue.extra);
      }
    }
    return next;
  }
  if (estatesLiquidationValue(state, debtor) < amount) {
    const fell = estatesPay(state, debtor, amount, creditor, { noDebt: true });
    if (fell.result) return fell;
    // The charge outlived its debtor: the floor must reach a live seat,
    // exactly as a mid-landing bankruptcy would leave it.
    if (fell.players[debtor]!.eliminated) return resumeAfterFall(fell);
    return fell;
  }
  return state;
}

/** Close the table: rank by net worth, richest first; the winner is the ranking's head. */
function finish(state: EstatesState, reason: string): EstatesState {
  const wealth = state.players.map((_, s) => estatesNetWorth(state, s as Seat));
  const order = state.players
    .map((_, s) => s as Seat)
    .sort((a, b) => wealth[b]! - wealth[a]! || a - b);
  const wealthSums = order.map((s) => wealth[s]!);
  void wealthSums;
  const winner = order[0] ?? null;
  let next: EstatesState = {
    ...state,
    result: { winner, reason, order, wealth, fell: state.fell },
    phase: { t: "end" },
  };
  next = logged(next, { kind: "over", seat: winner, amount: winner !== null ? wealth[winner]! : 0 });
  return next;
}

/* ── The landing resolver ────────────────────────────────────────────────── */

/**
 * What happens when a seat ARRIVES on a space (by dice — cards that move
 * arrive here too, in phase 3). Pure turn-flow: buys are deferred to the
 * offer/auction subphases, everything else settles immediately. `extra` is
 * the pending re-roll this landing may have to hand back.
 */
function resolveLanding(
  state: EstatesState,
  seat: Seat,
  spaceIndex: number,
  extra: boolean,
  rentMultiplier = 1
): EstatesState {
  const map = mapOf(state);
  const space = map.spaces[spaceIndex]!;
  let next = logged(state, { kind: "land", seat, space: spaceIndex });

  switch (space.kind) {
    case "go": {
      const salary = map.economy.salary * next.rules.goLandingMultiplier;
      next = {
        ...next,
        players: next.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + salary } : p)),
        phase: { t: extra ? "decide" : "end" },
      };
      next = logged(next, { kind: "salary", seat, amount: salary, space: spaceIndex });
      return next;
    }
    case "property":
    case "rail":
    case "utility": {
      const deed = next.deeds[spaceIndex]!;
      if (deed.owner === null) {
        // Unowned: the offer phase (buy, or pass to whatever the rules do with declined deeds).
        return { ...next, phase: { t: "offer", space: spaceIndex, extra } };
      }
      if (deed.owner === seat) return { ...next, phase: { t: extra ? "decide" : "end" } };
      const due = estatesRentDue(next, spaceIndex, (next.lastRoll ?? []).reduce((a, b) => a + b, 0)) * rentMultiplier;
      if (due > 0) {
        next = logged(next, { kind: "rent", seat, other: deed.owner, amount: due, space: spaceIndex });
        next = estatesPay(next, seat, due, deed.owner, { resume: extra ? "decide" : "end" });
        if (next.result) return next;
        if (next.phase.t === "debt") return next;
        if (next.players[seat]!.eliminated) return resumeAfterFall(next);
      }
      return { ...next, phase: { t: extra ? "decide" : "end" } };
    }
    case "tax": {
      next = logged(next, { kind: "tax", seat, amount: space.amount, space: spaceIndex });
      next = estatesPay(next, seat, space.amount, null, { resume: extra ? "decide" : "end" });
      if (next.result) return next;
      if (next.phase.t === "debt") return next;
      if (next.players[seat]!.eliminated) return resumeAfterFall(next);
      return { ...next, phase: { t: extra ? "decide" : "end" } };
    }
    case "free": {
      if (next.rules.freeParkingJackpot && next.pot > 0) {
        next = {
          ...next,
          players: next.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + next.pot } : p)),
          pot: 0,
          phase: { t: extra ? "decide" : "end" },
        };
        return logged(next, { kind: "jackpot", seat, amount: state.pot, space: spaceIndex });
      }
      return { ...next, phase: { t: extra ? "decide" : "end" } };
    }
    case "goto-jail":
      return lockup(next, seat);
    case "draw": {
      const deck = map.decks.find((d) => d.id === space.deck);
      if (!deck) throw new Error(`draw space references deck "${space.deck}", which the map does not define`);
      const pile = next.decks[deck.id] ?? freshDeck(state.seed ?? 0, deck.id, deck.cards.length);
      const topIndex = pile.order[0];
      const card = topIndex === undefined ? undefined : deck.cards[topIndex];
      if (!card) throw new Error(`deck "${deck.id}" ran dry without its reshuffle — an engine bug, not a turn`);
      let order = pile.order.slice(1);
      let reshuffles = pile.reshuffles;
      if (order.length === 0) {
        order = estatesShuffle(state.seed ?? 0, deck.id, reshuffles + 1, deck.cards.length);
        reshuffles += 1;
      }
      next = { ...next, decks: { ...next.decks, [deck.id]: { order, reshuffles } } };
      next = logged(next, { kind: "card", seat, space: spaceIndex, card: card.id, deck: deck.id });
      return applyCardEffects(next, seat, deck.id, card.id, card.effects, extra);
    }
    case "jail":
      // Peaceably passing the Lockup: you are just visiting.
      return { ...next, phase: { t: extra ? "decide" : "end" } };
  }
}

/** Straight to the Lockup: no Departure salary is ever collected on the way in. */
function lockup(state: EstatesState, seat: Seat): EstatesState {
  const map = mapOf(state);
  const jailIndex = map.spaces.findIndex((s) => s.kind === "jail");
  return logged(
    {
      ...state,
      players: state.players.map((p, s) => (s === seat ? { ...p, position: jailIndex, inJail: true, jailAttempts: 0 } : p)),
      phase: { t: "end" },
    },
    { kind: "jail", seat, space: jailIndex }
  );
}

/* ── The cards speak ─────────────────────────────────────────────────────── */

/**
 * The interpreter for the deck language. Effects apply in order; a move
 * effect is always a card's final word (the map validator refuses anything
 * after it), so the landing a card causes is the landing the turn resolves —
 * with full rents, offers and auctions, just like dice moved you there. A
 * charge the drawer must pay and cannot cover in cash opens the debt
 * subphase exactly as tax and rent do, and anything the card still owed the
 * table (its remaining effects, or the next recipients of a pass-the-hat
 * payout) rides along in the debt's queue — settlement finishes the card.
 */
function applyCardEffects(
  state: EstatesState,
  seat: Seat,
  deckId: string,
  cardId: string,
  effects: EstatesCardEffect[],
  extra: boolean,
  pendingRecipients?: Seat[]
): EstatesState {
  const map = mapOf(state);
  let next = state;
  const resume: "decide" | "end" = extra ? "decide" : "end";
  /** Attach the card's unfinished business to a debt it opened. */
  const suspend = (after: EstatesState, rest: EstatesCardEffect[], payEach?: EstatesCardQueue["payEach"]) => {
    if (after.phase.t !== "debt") return after;
    if (rest.length === 0 && !payEach) return after;
    return { ...after, phase: { ...after.phase, queue: { deck: deckId, cardId, effects: rest, extra, payEach } } } as EstatesState;
  };

  for (const [i, effect] of effects.entries()) {
    if (next.result || next.players[seat]!.eliminated) break;
    if (next.phase.t === "debt") break; // suspended by the previous effect; settlement resumes the card
    const rest = effects.slice(i + 1);

    switch (effect.type) {
      case "money": {
        if (effect.amount >= 0) {
          next = {
            ...next,
            players: next.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + effect.amount } : p)),
          };
        } else {
          next = suspend(estatesPay(next, seat, -effect.amount, null, { resume }), rest);
        }
        break;
      }
      case "money-each-player": {
        const others = pendingRecipients ?? liveSeats(next).filter((s) => s !== seat);
        for (const [j, other] of others.entries()) {
          if (next.result || next.players[seat]!.eliminated) break;
          if (effect.amount >= 0) {
            // The table pays the drawer — from bystander purses, sharp; there is no subphase on someone else's turn.
            next = estatesPay(next, other, effect.amount, seat);
          } else {
            const paid = estatesPay(next, seat, -effect.amount, other, { resume });
            next = suspend(
              paid,
              rest,
              others.slice(j + 1).length > 0
                ? { amount: -effect.amount, recipients: others.slice(j + 1) }
                : undefined
            );
            if (next.phase.t === "debt") break;
          }
        }
        break;
      }
      case "move-to": {
        const dest = effect.space === "go" ? 0 : map.spaces.findIndex((sp) => "name" in sp && sp.name === effect.space);
        if (dest === -1) throw new Error(`card effect moves to "${effect.space}", absent from the map`);
        next = travelCard(next, seat, dest, effect.collectGo ?? false, extra);
        break;
      }
      case "move-back": {
        const dest = (next.players[seat]!.position - effect.spaces + map.spaces.length * 2) % map.spaces.length;
        next = travelCard(next, seat, dest, false, extra);
        break;
      }
      case "move-nearest": {
        const from = next.players[seat]!.position;
        let dest = -1;
        for (let step = 1; step <= map.spaces.length; step++) {
          const cand = (from + step) % map.spaces.length;
          if (map.spaces[cand]!.kind === effect.spaceKind) {
            dest = cand;
            break;
          }
        }
        if (dest === -1) throw new Error(`the map has no ${effect.spaceKind} to move to`);
        // "Advance" cards pay Departure salary on the way through (the classic reading).
        next = travelCard(next, seat, dest, true, extra, effect.rentMultiplier ?? 1);
        break;
      }
      case "go-to-jail":
        next = lockup(next, seat);
        break;
      case "jail-free":
        next = {
          ...next,
          players: next.players.map((p, s) => (s === seat ? { ...p, jailFreeCards: p.jailFreeCards + 1 } : p)),
        };
        break;
      case "repair": {
        let total = 0;
        for (let d = 0; d < next.deeds.length; d++) {
          const deed = next.deeds[d];
          if (!deed || deed.owner !== seat) continue;
          total += deed.houses === 5 ? effect.perHotel : effect.perHouse * deed.houses;
        }
        if (total > 0) next = suspend(estatesPay(next, seat, total, null, { resume }), rest);
        break;
      }
    }
    // A move effect closes the card (validation guarantees it is last).
    if (effect.type.startsWith("move") || effect.type === "go-to-jail") break;
    if (next.phase.t === "debt") break;
  }
  /*
   * The card has spoken; the turn carries on from where the CAST left it.
   *
   * Every other landing ends by writing `extra ? "decide" : "end"` itself. A
   * card only did so when one of its effects happened to — a move, the Lockup,
   * a bill the drawer could not cover. A card that merely hands something over
   * (cash from the bank, the keepable key, a repair bill for an estate with no
   * houses on it, a fee paid outright) touched no phase at all, so the turn was
   * still sitting in the "decide" it was cast from and the drawer could simply
   * cast again: a free second roll, no doubles required. On the classic map
   * that was one first roll in twenty.
   *
   * Only an untouched "decide" is rewritten. Anything an effect chose — "end",
   * a debt, an offer, an auction — stands, and a fallen drawer is the caller's
   * to hand on.
   */
  if (!next.result && !next.players[seat]!.eliminated && next.phase.t === "decide") {
    next = { ...next, phase: { t: resume } };
  }
  return next;
}

/** Card travel: position, the salary an "advance" owes, then the landing — the same resolver dice use. */
function travelCard(
  state: EstatesState,
  seat: Seat,
  dest: number,
  collectGo: boolean,
  extra: boolean,
  rentMultiplier = 1
): EstatesState {
  const map = mapOf(state);
  const from = state.players[seat]!.position;
  let next: EstatesState = {
    ...state,
    players: state.players.map((p, s) => (s === seat ? { ...p, position: dest } : p)),
  };
  if (collectGo && dest < from) {
    next = {
      ...next,
      players: next.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + map.economy.salary } : p)),
    };
    next = logged(next, { kind: "salary", seat, amount: map.economy.salary });
  }
  return resolveLanding(next, seat, dest, extra, rentMultiplier);
}

/* ── Movement ────────────────────────────────────────────────────────────── */

/** Walk `steps` spaces: Departure pays on the way past, then resolve the landing. */
function travel(state: EstatesState, seat: Seat, steps: number, extra: boolean): EstatesState {
  const map = mapOf(state);
  const from = state.players[seat]!.position;
  const dest = (from + steps) % map.spaces.length;
  let next: EstatesState = {
    ...state,
    players: state.players.map((p, s) => (s === seat ? { ...p, position: dest } : p)),
  };
  if (from + steps >= map.spaces.length && dest !== 0) {
    // Passing Departure (landing ON it is priced by resolveLanding instead).
    next = {
      ...next,
      players: next.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + map.economy.salary } : p)),
    };
    next = logged(next, { kind: "salary", seat, amount: map.economy.salary });
  }
  return resolveLanding(next, seat, dest, extra);
}

/* ── The cast, and its consequences ──────────────────────────────────────── */

function castAndMove(state: EstatesState, seat: Seat, fromJail: boolean): EstatesState {
  const count = state.rules.speedDie ? 3 : 2;
  const dice = estatesDice(state.seed ?? 0, state.rolls, count);
  const total = dice.reduce((a, b) => a + b, 0);
  const matched = state.rules.speedDie ? dice.every((d) => d === dice[0]) : dice[0] === dice[1];

  let next: EstatesState = {
    ...state,
    rolls: state.rolls + 1,
    lastRoll: dice,
  };
  next = logged(next, { kind: "roll", seat, dice });

  if (fromJail) {
    if (matched) {
      // Doubles open the door — but they do NOT buy a second cast (classic rule).
      next = {
        ...next,
        players: next.players.map((p, s) => (s === seat ? { ...p, inJail: false, jailAttempts: 0 } : p)),
      };
      next = logged(next, { kind: "fine", seat, amount: 0 });
      return travel(next, seat, total, false);
    }
    const attempts = next.players[seat]!.jailAttempts + 1;
    if (attempts >= next.rules.jailTurns) {
      // Out of patience: the fine is mandatory now, then you move by this cast.
      next = {
        ...next,
        players: next.players.map((p, s) => (s === seat ? { ...p, jailAttempts: attempts } : p)),
      };
      next = logged(next, { kind: "fine", seat, amount: next.rules.jailFine });
      next = estatesPay(next, seat, next.rules.jailFine, null);
      if (next.result) return next;
      if (next.players[seat]!.eliminated) return resumeAfterFall(next);
      next = { ...next, players: next.players.map((p, s) => (s === seat ? { ...p, inJail: false, jailAttempts: 0 } : p)) };
      return travel(next, seat, total, false);
    }
    next = {
      ...next,
      players: next.players.map((p, s) => (s === seat ? { ...p, jailAttempts: attempts } : p)),
      phase: { t: "end" },
    };
    return next;
  }

  if (matched && state.doubles >= 2) {
    // Three straight doubles: no landing, no settle — straight to the Lockup.
    return lockup(next, seat);
  }
  const doubles = matched ? state.doubles + 1 : 0;
  next = { ...next, doubles };
  return travel(next, seat, total, matched);
}

/* ── Auctions (the subphase) ─────────────────────────────────────────────── */

/** Open the bidding for a declined deed: everyone live may bid, turn order from the decliner. */
function openAuction(state: EstatesState, decliner: Seat, space: number, extra: boolean): EstatesState {
  const bidders: Seat[] = [];
  let s: Seat | null = decliner;
  while (s !== null && bidders.length < state.seats) {
    bidders.push(s);
    s = nextLive(state.players, s);
    if (s === decliner) break;
  }
  return logged(
    { ...state, phase: { t: "auction", space, bidders, cursor: 0, topBid: 0, topBidder: null, extra } },
    { kind: "auction-open", seat: null, space }
  );
}

/** The auction's conclusion: sale, or the deed resting with the bank. */
function closeAuction(
  state: EstatesState & { phase: Extract<EstatesPhase, { t: "auction" }> },
  resume: "decide" | "end"
): EstatesState {
  const phase = state.phase;
  if (phase.topBidder !== null && phase.topBid > 0) {
    const deeds = state.deeds.map((deed, i) => (i === phase.space ? { ...deed!, owner: phase.topBidder } : deed));
    const players = state.players.map((p, s) => (s === phase.topBidder ? { ...p, cash: p.cash - phase.topBid } : p));
    return logged(
      { ...state, deeds, players, phase: { t: resume } },
      { kind: "auction-sold", seat: phase.topBidder, amount: phase.topBid, space: phase.space }
    );
  }
  return logged({ ...state, phase: { t: resume } }, { kind: "auction-dead", seat: null, space: phase.space });
}

/* ── Turn hand-off ───────────────────────────────────────────────────────── */

/**
 * End the current turn and seat the next live player.
 *
 * The hand-off is also where the rules' round bound is read: a table with a
 * `roundLimit` falls when the last seat of the limit's round hands on, and it
 * falls the way every other ending does — ranked by net worth, exactly like
 * `finish` does for a bankruptcy. A limit of 0 is the founding marathon and
 * costs one comparison; a table that never reaches its bound behaves as if the
 * field were not there.
 */
function advanceTurn(state: EstatesState): EstatesState {
  const next = nextLive(state.players, state.turn);
  if (next === null) return state;
  const turns = state.turns + 1;
  const handoff: EstatesState = { ...state, turns, turn: next, phase: { t: "decide" }, doubles: 0, lastRoll: null };
  if (state.rules.roundLimit > 0 && turns >= state.rules.roundLimit * state.seats) {
    return finish(handoff, "round-limit");
  }
  return handoff;
}

/* ── The trade table ─────────────────────────────────────────────────────── */

/**
 * What's left of an offer after the floor has walked on: at ACCEPT time the
 * whole thing is re-proven — proposer alive and still holding every give deed,
 * key and coin; responder alive, solvent for their take-money, holding their
 * take deeds and keys. An offer that fails at the hammer is not executed
 * half-way; it stays on the table for the responder to decline (or the
 * physics of concede to clear).
 */
export function estatesTradeValid(state: EstatesState, offer: EstatesTrade): boolean {
  if (offer.by === offer.to) return false;
  const by = state.players[offer.by];
  const to = state.players[offer.to];
  if (!by || !to || by.eliminated || to.eliminated) return false;
  if (new Set(offer.giveSpaces).size !== offer.giveSpaces.length) return false;
  if (new Set(offer.takeSpaces).size !== offer.takeSpaces.length) return false;
  if (offer.giveSpaces.length === 0 && offer.takeSpaces.length === 0 && offer.giveMoney === 0 && offer.takeMoney === 0 && offer.giveKeys === 0 && offer.takeKeys === 0) return false;
  if (offer.giveSpaces.some((s) => offer.takeSpaces.includes(s))) return false;
  if (by.cash < offer.giveMoney || by.jailFreeCards < offer.giveKeys) return false;
  if (to.jailFreeCards < offer.takeKeys) return false;
  for (const idx of offer.giveSpaces) {
    if (!state.deeds[idx] || state.deeds[idx]!.owner !== offer.by) return false;
  }
  for (const idx of offer.takeSpaces) {
    if (!state.deeds[idx] || state.deeds[idx]!.owner !== offer.to) return false;
  }
  return true;
}

/**
 * The hammer falls: every term settles INSIDE one move — cash both ways,
 * keys both ways, deeds both ways. The one rule nobody may trade their way
 * around is that houses need a completed street to stand on: a deed arriving
 * with lumber for a buyer who still does not own its group sells that lumber
 * back to the bank on the spot, at the shared half-price, logged as a sell.
 */
export function estatesTradeExecute(state: EstatesState, offer: EstatesTrade, resume: EstatesPhaseBase): EstatesState {
  const map = mapOf(state);
  const players = state.players.map((p, s) =>
    s === offer.by
      ? { ...p, cash: p.cash - offer.giveMoney + offer.takeMoney, jailFreeCards: p.jailFreeCards - offer.giveKeys + offer.takeKeys }
      : s === offer.to
        ? { ...p, cash: p.cash - offer.takeMoney + offer.giveMoney, jailFreeCards: p.jailFreeCards - offer.takeKeys + offer.giveKeys }
        : p
  );
  const deeds = state.deeds.map((d, i) => {
    if (!d) return d;
    if (offer.giveSpaces.includes(i)) return { ...d, owner: offer.to };
    if (offer.takeSpaces.includes(i)) return { ...d, owner: offer.by };
    return d;
  });
  let next: EstatesState = { ...state, players, deeds, phase: resume };
  next = logged(next, { kind: "trade", seat: offer.by, other: offer.to, amount: offer.giveMoney });
  for (const idx of [...offer.giveSpaces, ...offer.takeSpaces]) {
    const space = map.spaces[idx]!;
    const deed = next.deeds[idx]!;
    if (space.kind !== "property" || deed.houses === 0) continue;
    const newOwner = deed.owner!;
    let owns = true;
    for (let j = 0; j < map.spaces.length; j++) {
      const sp = map.spaces[j]!;
      if (sp.kind === "property" && sp.group === space.group && next.deeds[j]?.owner !== newOwner) {
        owns = false;
        break;
      }
    }
    if (!owns) {
      const refund = estateSaleValue(map, idx, deed.houses);
      next = {
        ...next,
        players: next.players.map((p, s) => (s === newOwner ? { ...p, cash: p.cash + refund } : p)),
        deeds: next.deeds.map((d, i) => (i === idx ? { ...d!, houses: 0 as const } : d)),
      };
      next = logged(next, { kind: "sell", seat: newOwner, amount: refund, space: idx });
    }
  }
  return next;
}

/* ── Buildings and liens ─────────────────────────────────────────────────── */

/**
 * The two read-models build/sell/mortgage/redeem share with the hint layer:
 * WHICH spaces a seat may act on, in which direction. Even-build (when the
 * table's rules demand it) is the founding rule that a group rises TOGETHER —
 * no second house anywhere before a first everywhere, the hotel after four
 * on every street. With the rule off, a group may build its streets unevenly
 * but each street still climbs one rung at a time and hotels still cost four
 * houses first. Houses on a group are only reachable while the seat owns the
 * WHOLE group and no member is mortgaged (a lien on any street freezes the
 * contractor for all of them); mortgaging needs every member building-free.
 */
export function estatesBuildables(state: EstatesState, seat: Seat): number[] {
  const map = mapOf(state);
  const out: number[] = [];
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    const deed = state.deeds[i];
    if (space.kind !== "property" || !deed || deed.owner !== seat || deed.houses >= 5) continue;
    if (!ownsGroup(state, map, space.group, seat)) continue;
    const members = map.spaces
      .map((sp, idx) => (sp.kind === "property" && sp.group === space.group ? { idx, sp } : null))
      .filter((m): m is { idx: number; sp: EstatesSpaceProperty } => m !== null);
    if (members.some((m) => state.deeds[m.idx]?.mortgaged)) continue;
    if (state.players[seat]!.cash < (space as EstatesSpaceProperty).houseCost) continue;
    if (state.rules.evenBuild) {
      const minHouses = Math.min(...members.map((m) => state.deeds[m.idx]!.houses));
      if (deed.houses !== minHouses) continue;
    }
    out.push(i);
  }
  return out;
}
type EstatesSpaceProperty = Extract<import("./types").EstatesSpace, { kind: "property" }>;

export function estatesSellables(state: EstatesState, seat: Seat): number[] {
  const map = mapOf(state);
  const out: number[] = [];
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    const deed = state.deeds[i];
    if (space.kind !== "property" || !deed || deed.owner !== seat || deed.houses === 0) continue;
    if (state.rules.evenBuild) {
      const members = map.spaces.filter((sp) => sp.kind === "property" && sp.group === space.group);
      const maxHouses = Math.max(...members.map((_, j) => {
        const d = state.deeds[map.spaces.indexOf(members[j]!)]!;
        return d.houses;
      }));
      if (deed.houses !== maxHouses) continue;
    }
    out.push(i);
  }
  return out;
}

export function estatesMortgageables(state: EstatesState, seat: Seat): number[] {
  const map = mapOf(state);
  const out: number[] = [];
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    const deed = state.deeds[i];
    if (!deed || deed.owner !== seat || deed.mortgaged) continue;
    if (space.kind === "property") {
      const groupBusy = map.spaces.some(
        (sp, j) => sp.kind === "property" && sp.group === space.group && (state.deeds[j]?.houses ?? 0) > 0
      );
      if (groupBusy) continue;
    }
    out.push(i);
  }
  return out;
}

export function estatesRedeemables(state: EstatesState, seat: Seat): number[] {
  const map = mapOf(state);
  const out: number[] = [];
  for (let i = 0; i < map.spaces.length; i++) {
    const deed = state.deeds[i];
    if (!deed || deed.owner !== seat || !deed.mortgaged) continue;
    const cost = Math.ceil(estatesMortgageValue(map, i) * 1.1);
    if (state.players[seat]!.cash >= cost) out.push(i);
  }
  return out;
}

/** The price of lifting a lien: its face plus the ten percent the bank charged. */
export function estatesRedeemCost(map: EstatesMap, spaceIndex: number): number {
  return Math.ceil(estatesMortgageValue(map, spaceIndex) * 1.1);
}

/* ── The engine ──────────────────────────────────────────────────────────── */

/**
 * The ONE way a legal move is answered: the successor plus the envelope's
 * verdict, read off the successor rather than assumed.
 *
 * The distinction matters because MatChat Estates has more than one way for a
 * move the actor DIDN'T just watch finish the table: a charge can bankrupt
 * them mid-landing, their own card can empty the purse, and the rules' round
 * bound falls on the hand-off at the end of a turn. Every branch here returns
 * through this helper, so a finished table can never be reported as active
 * (which would leave the row's status behind the state's own verdict).
 */
function settled(state: EstatesState, moves: EstatesMove[]): ApplyResult<EstatesState> {
  const result = state.result;
  return {
    ok: true,
    state: { ...state, moves },
    finished: result !== null,
    winnerSeat: result?.winner ?? null,
    reason: result?.reason,
  };
}

/**
 * The seat law each mode answers for — the SAME law `initialState` enforces
 * when the table is built (a duel is two, ffa is three or more, teams an even
 * four or more). Declared beside the choice that wants it so the start sheet
 * can shut the chip a chair count cannot satisfy, and the challenge path can
 * strip a misfit before the wire. A mode absent here fits any table this kind
 * seats.
 */
const MODE_SEAT_RULE: Partial<Record<EstatesMode, { min?: number; max?: number; even?: boolean }>> = {
  duel: { min: 2, max: 2 },
  ffa: { min: 3 },
  teams2v2: { min: 4, even: true },
};

export const estates: GameEngine<EstatesState, EstatesMove> = {
  kind: "estates",
  label: "MatChat Estates",
  icon: "🏙️",
  moveSchema: estatesMoveSchema,
  configSchema: estatesConfigSchema,
  maxStateBytes: ESTATES_MAX_STATE_BYTES,
  seats: { min: 2, max: 8 } as const,
  // The board is a room: the sheet plays edge-to-edge (GameBoardSurface reads
  // this to drop its scrolling chrome).
  fullscreen: true,
  // The host's table settings, drawn by the start sheets from this one
  // declaration — the schema is what actually judges whatever is sent.
  configFields: [
    {
      id: "mode",
      label: "Game mode",
      blurb: "The house style — every preset changes named rules, never cosmetics.",
      kind: "select",
      // Seat law per mode comes from MODE_SEAT_RULE — the chips the current
      // chair count cannot satisfy draw disabled in the sheet.
      options: ESTATES_MODES.map((m) => ({
        value: m,
        label: ESTATES_MODE_LABEL[m],
        blurb: ESTATES_MODE_BLURB[m],
        seatRule: MODE_SEAT_RULE[m],
      })),
      preset: "classic",
    },
    {
      id: "rules.startingMoney",
      label: "Starting money",
      blurb: "Everyone's opening purse — the map's own is $1,500.",
      kind: "stepper",
      min: 500,
      max: 5000,
      step: 100,
      preset: 1500,
    },
    {
      id: "rules.auctions",
      label: "Auctions",
      blurb: "A declined street goes under the hammer instead of resting with the bank.",
      kind: "toggle",
      preset: true,
    },
    {
      id: "rules.evenBuild",
      label: "Even build",
      blurb: "Lumber must rise level across a set — no lumping four houses on one street.",
      kind: "toggle",
      preset: true,
    },
    {
      id: "rules.freeParkingJackpot",
      label: "Fountain jackpot",
      blurb: "Taxes and fines pool at Fountain Rest for the first one to rest there.",
      kind: "toggle",
      preset: false,
    },
    {
      id: "rules.speedDie",
      label: "Speed die",
      blurb: "A third die rolls with the pair — more hops, more buses, more chaos.",
      kind: "toggle",
      preset: false,
    },
    {
      id: "rules.jailFine",
      label: "Lockup fine",
      blurb: "What it costs to buy your way out of the Lockup.",
      kind: "stepper",
      min: 0,
      max: 500,
      step: 10,
      preset: 50,
    },
    {
      id: "rules.endOnFirstBankruptcy",
      label: "End at first fall",
      blurb: "The game closes the moment the first purse empties — ranked by worth.",
      kind: "toggle",
      preset: false,
    },
    {
      id: "rules.roundLimit",
      label: "Round limit",
      blurb: "Full rounds (one turn each) before the gavel falls on the clock and the richest purse takes the city. 0 plays it out.",
      kind: "stepper",
      min: 0,
      max: 60,
      step: 5,
      preset: 0,
    },
  ],

  initialState(seed = randomSeed(), options): EstatesState {
    // Defensive: the queries layer already parsed the config against this
    // engine's own schema; a caller that skipped a step gets the same door.
    const config: EstatesConfig = estatesConfigSchema.parse(
      options?.config ?? { mapId: "classic", mode: "classic" }
    );
    const map = mapFor(config.mapId);
    if (!map) throw new Error(`estates: unknown map "${config.mapId}"`);
    const seats = options?.seats ?? 2;
    if (seats < 2 || seats > 8) throw new Error(`estates seats ${seats} out of range (2–8)`);
    // Mode/seat coherence lives here, the one place the guest list and the
    // rules are both visible — configSchema can never see the party.
    if (config.mode === "duel" && seats !== 2) throw new Error("estates: the duel is a two-player game");
    if (config.mode === "ffa" && seats < 3) throw new Error("estates: free-for-all needs at least three players");
    if (config.mode === "teams2v2" && (seats < 4 || seats % 2 !== 0)) {
      throw new Error("estates: teams need an even table of four or more");
    }
    const rules = resolveEstatesRules(config, map);
    const deeds = map.spaces.map((space): EstatesDeed | null =>
      space.kind === "property" || space.kind === "rail" || space.kind === "utility"
        ? { owner: null, houses: 0, mortgaged: false }
        : null
    );
    const zero: EstatesState = {
      v: GAME_STATE_VERSION,
      result: null,
      seed,
      rolls: 0,
      turns: 0,
      turn: 0,
      phase: { t: "decide" },
      doubles: 0,
      lastRoll: null,
      seats,
      rules,
      map: map.id,
      players: Array.from({ length: seats }, () => ({
        cash: rules.startingMoney,
        position: 0,
        inJail: false,
        jailAttempts: 0,
        jailFreeCards: 0,
        eliminated: false,
      })),
      deeds,
      pot: 0,
      decks: Object.fromEntries(map.decks.map((deck) => [deck.id, freshDeck(seed, deck.id, deck.cards.length)])),
      fell: [],
      log: [],
      logSeq: 0,
      moves: [],
    };
    return logged(zero, { kind: "start", seat: null, amount: rules.startingMoney });
  },

  seatOf(state) {
    if (state.result) return null;
    const phase = state.phase;
    if (phase.t === "auction") return phase.bidders[phase.cursor] ?? null;
    if (phase.t === "trade") return phase.offer.to;
    return state.turn;
  },

  sideOf(state, seat) {
    return state.rules.teams === "duos" ? Math.floor(seat / 2) : seat;
  },

  /**
   * The table's secrets are one number: the seed — every cash figure, every
   * position, the pot and the auction's standings are public knowledge thrown
   * in the open. Only the future (the rolls not yet cast) is hidden.
   */
  /** Hidden information: the seed leaves, and the still-undrawn pile orders go
   *  face-down behind same-length placeholders — the client reads pile sizes
   *  (and reshuffle counts) off the mask itself. Restoring seed and decks
   *  reassembles the state byte for byte. */
  redact(state) {
    return {
      ...state,
      seed: null,
      decks: Object.fromEntries(
        Object.entries(state.decks).map(([id, d]) => [id, { order: d.order.map(() => -1), reshuffles: d.reshuffles }])
      ),
    };
  },

  applyMove(state, move, seat): ApplyResult<EstatesState> {
    // Out-of-schema payloads refuse aloud; the switch below never falls off the end.
    if (typeof move !== "object" || move === null || typeof (move as { action?: unknown }).action !== "string") {
      return { ok: false, reason: "invalid-move" };
    }
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== this.seatOf(state)) return { ok: false, reason: "not-your-turn" };
    const map = mapOf(state);
    const player = state.players[seat];
    if (!player || player.eliminated) return { ok: false, reason: "invalid-move" };
    const moves = [...state.moves, move];
    const phase = state.phase;

    switch (move.action) {
      case "roll": {
        if (phase.t !== "decide") return { ok: false, reason: "invalid-move" };
        // A cast can kill its own thrower — the rent they landed on, the levy,
        // a card that emptied the purse — and a bankrupt seat cannot say
        // "end". Before this guard the table could be left pointing at an
        // eliminated player with no legal move on earth: the frozen table the
        // 4-seat soak found (docs/MONOPOLY_AUDIT.md §the-dropped-turn).
        const after = resumeIfFallen(castAndMove(state, seat, player.inJail), seat);
        return { ok: true, state: { ...after, moves }, finished: after.result !== null, winnerSeat: after.result?.winner ?? null, reason: after.result?.reason };
      }
      case "pay-fine": {
        if (phase.t !== "decide" || !player.inJail) return { ok: false, reason: "invalid-move" };
        const fine = state.rules.jailFine;
        let next = logged(state, { kind: "fine", seat, amount: fine });
        next = estatesPay(next, seat, fine, null);
        if (next.result) return { ok: true, state: { ...next, moves }, finished: true, winnerSeat: next.result.winner, reason: next.result.reason };
        if (next.players[seat]!.eliminated) return settled(resumeAfterFall(next), moves);
        next = { ...next, players: next.players.map((p, s) => (s === seat ? { ...p, inJail: false, jailAttempts: 0 } : p)) };
        next = logged(next, { kind: "key", seat });
        return settled(next, moves);
      }
      case "use-key": {
        if (phase.t !== "decide" || !player.inJail || player.jailFreeCards < 1) return { ok: false, reason: "invalid-move" };
        let next: EstatesState = {
          ...state,
          players: state.players.map((p, s) => (s === seat ? { ...p, inJail: false, jailAttempts: 0, jailFreeCards: p.jailFreeCards - 1 } : p)),
        };
        next = logged(next, { kind: "key", seat });
        return settled(next, moves);
      }
      case "buy": {
        if (phase.t !== "offer") return { ok: false, reason: "invalid-move" };
        const space = map.spaces[phase.space]!;
        if (space.kind !== "property" && space.kind !== "rail" && space.kind !== "utility") return { ok: false, reason: "invalid-move" };
        if (player.cash < space.price) return { ok: false, reason: "invalid-move" };
        const deeds = state.deeds.map((d, i) => (i === phase.space ? { ...d!, owner: seat } : d));
        const players = state.players.map((p, s) => (s === seat ? { ...p, cash: p.cash - space.price } : p));
        let next: EstatesState = { ...state, deeds, players, phase: { t: phase.extra ? "decide" : "end" } };
        next = logged(next, { kind: "buy", seat, amount: space.price, space: phase.space });
        return settled(next, moves);
      }
      case "pass": {
        if (phase.t !== "offer") return { ok: false, reason: "invalid-move" };
        let next: EstatesState = logged(state, { kind: "pass", seat, space: phase.space });
        if (state.rules.auctions) {
          next = openAuction(next, seat, phase.space, phase.extra);
        } else {
          next = { ...next, phase: { t: phase.extra ? "decide" : "end" } };
        }
        return settled(next, moves);
      }
      case "bid": {
        if (phase.t !== "auction") return { ok: false, reason: "invalid-move" };
        if (move.amount <= phase.topBid) return { ok: false, reason: "invalid-move" };
        if (move.amount > player.cash) return { ok: false, reason: "invalid-move" };
        const auction = { ...phase, topBid: move.amount, topBidder: seat, cursor: (phase.cursor + 1) % phase.bidders.length };
        let next: EstatesState = { ...state, phase: auction };
        next = logged(next, { kind: "bid", seat, amount: move.amount, space: phase.space });
        // A sole remaining bidder wins on their first bid. Otherwise the cursor
        // wraps back to the same bidder, allowing them to outbid themselves
        // indefinitely and leaving a bot turn stuck at the move limit.
        if (auction.bidders.length === 1) next = closeAuction({ ...next, phase: auction }, phase.extra ? "decide" : "end");
        return settled(next, moves);
      }
      case "fold": {
        if (phase.t !== "auction") return { ok: false, reason: "invalid-move" };
        // The standing bid dies with a fold by its bidder — remaining bidders
        // stand only for bids they have not yet had to beat (documented:
        // auction money moves only at the hammer, so nothing is refunded).
        const bidders = phase.bidders.filter((s) => s !== seat);
        let topBid = phase.topBid;
        let topBidder = phase.topBidder;
        if (topBidder === seat) {
          topBid = 0;
          topBidder = null;
        }
        let next: EstatesState = logged(state, { kind: "fold", seat, space: phase.space });
        if (bidders.length === 0 || (bidders.length === 1 && topBidder === bidders[0])) {
          next = closeAuction({ ...next, phase: { ...phase, bidders, cursor: 0, topBid, topBidder } }, phase.extra ? "decide" : "end");
        } else {
          const cursor = phase.cursor % Math.max(1, bidders.length);
          next = { ...next, phase: { ...phase, bidders, cursor, topBid, topBidder } };
        }
        return settled(next, moves);
      }
      case "build": {
        if (phase.t !== "decide" && phase.t !== "end") return { ok: false, reason: "invalid-move" };
        const space = map.spaces[move.space];
        if (!space || space.kind !== "property" || !estatesBuildables(state, seat).includes(move.space)) {
          return { ok: false, reason: "invalid-move" };
        }
        const deed = state.deeds[move.space]!;
        const next = logged(
          {
            ...state,
            players: state.players.map((p, s) => (s === seat ? { ...p, cash: p.cash - space.houseCost } : p)),
            deeds: state.deeds.map((d, i) => (i === move.space ? { ...d!, houses: (deed.houses + 1) as EstatesDeed["houses"] } : d)),
          },
          { kind: "build", seat, amount: space.houseCost, space: move.space }
        );
        return settled(next, moves);
      }
      case "sell": {
        if (phase.t !== "decide" && phase.t !== "end" && phase.t !== "debt") return { ok: false, reason: "invalid-move" };
        const space = map.spaces[move.space];
        if (!space || space.kind !== "property" || !estatesSellables(state, seat).includes(move.space)) {
          return { ok: false, reason: "invalid-move" };
        }
        const deed = state.deeds[move.space]!;
        const refund = Math.floor(space.houseCost / 2);
        let next = logged(
          {
            ...state,
            players: state.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + refund } : p)),
            deeds: state.deeds.map((d, i) => (i === move.space ? { ...d!, houses: (deed.houses - 1) as EstatesDeed["houses"] } : d)),
          },
          { kind: "sell", seat, amount: refund, space: move.space }
        );
        next = trySettleDebt(next);
        return {
          ok: true,
          state: { ...next, moves },
          finished: next.result !== null,
          winnerSeat: next.result?.winner ?? null,
          reason: next.result?.reason,
        };
      }
      case "mortgage": {
        if (phase.t !== "decide" && phase.t !== "end" && phase.t !== "debt") return { ok: false, reason: "invalid-move" };
        if (!estatesMortgageables(state, seat).includes(move.space)) return { ok: false, reason: "invalid-move" };
        const credit = estatesMortgageValue(map, move.space);
        let next = logged(
          {
            ...state,
            players: state.players.map((p, s) => (s === seat ? { ...p, cash: p.cash + credit } : p)),
            deeds: state.deeds.map((d, i) => (i === move.space ? { ...d!, mortgaged: true } : d)),
          },
          { kind: "mortgage", seat, amount: credit, space: move.space }
        );
        next = trySettleDebt(next);
        return {
          ok: true,
          state: { ...next, moves },
          finished: next.result !== null,
          winnerSeat: next.result?.winner ?? null,
          reason: next.result?.reason,
        };
      }
      case "redeem": {
        if (phase.t !== "decide" && phase.t !== "end") return { ok: false, reason: "invalid-move" };
        if (!estatesRedeemables(state, seat).includes(move.space)) return { ok: false, reason: "invalid-move" };
        const cost = estatesRedeemCost(map, move.space);
        const next = logged(
          {
            ...state,
            players: state.players.map((p, s) => (s === seat ? { ...p, cash: p.cash - cost } : p)),
            deeds: state.deeds.map((d, i) => (i === move.space ? { ...d!, mortgaged: false } : d)),
          },
          { kind: "redeem", seat, amount: cost, space: move.space }
        );
        return settled(next, moves);
      }
      case "trade-offer": {
        if (phase.t !== "decide" && phase.t !== "end" && phase.t !== "debt") return { ok: false, reason: "invalid-move" };
        const offer: EstatesTrade = {
          by: seat,
          to: move.to as Seat,
          giveMoney: move.giveMoney ?? 0,
          giveSpaces: move.giveSpaces ?? [],
          giveKeys: move.giveKeys ?? 0,
          takeMoney: move.takeMoney ?? 0,
          takeSpaces: move.takeSpaces ?? [],
          takeKeys: move.takeKeys ?? 0,
        };
        if (!estatesTradeValid(state, offer)) return { ok: false, reason: "invalid-move" };
        const next = logged(
          { ...state, phase: { t: "trade", offer, resume: phase } },
          { kind: "trade-open", seat, other: offer.to, amount: offer.giveMoney }
        );
        return settled(next, moves);
      }
      case "trade-answer": {
        if (phase.t !== "trade" || seat !== phase.offer.to) return { ok: false, reason: "invalid-move" };
        const { offer, resume } = phase;
        if (!move.accept) {
          const next = logged({ ...state, phase: resume }, { kind: "trade-no", seat, other: offer.by });
          return settled(trySettleDebt(next), moves);
        }
        // Re-validate at the hammer: the table stood still while the question
        // hung, but a bystander's concede may have changed the guest list.
        if (!estatesTradeValid(state, offer) || state.players[offer.to]!.cash < offer.takeMoney || state.players[offer.to]!.jailFreeCards < offer.takeKeys) {
          return { ok: false, reason: "invalid-move" };
        }
        const executed = estatesTradeExecute(state, offer, resume);
        return {
          ok: true,
          state: { ...trySettleDebt(executed), moves },
          finished: executed.result !== null,
          winnerSeat: executed.result?.winner ?? null,
          reason: executed.result?.reason,
        };
      }
      case "end": {
        if (phase.t !== "end") return { ok: false, reason: "invalid-move" };
        // Handing on can now END the table (the rules' round bound), so the
        // finish is read off the successor rather than assumed away.
        const next = advanceTurn(state);
        if (next.result) {
          return { ok: true, state: { ...next, moves }, finished: true, winnerSeat: next.result.winner, reason: next.result.reason };
        }
        if (this.seatOf(next) === null) return { ok: false, reason: "invalid-move" };
        return settled(next, moves);
      }
    }
    return { ok: false, reason: "invalid-move" };
  },

  /**
   * A seat walking away from a running table. The estate settles to the BANK
   * (the classic exit: buildings returned, deeds unimproved, purse to the pot
   * or oblivion), every pending subphase the seat touched is repaired — the
   * auction refolds around them, the interrupted turn hands itself on — and
   * the table decides whether one side is left standing. When the exit ends
   * the game the verdict is a normal finish with reason `resign`, so the
   * results screen never has to invent a word.
   */
  concede(state, seat): ApplyResult<EstatesState> {
    if (state.result) return { ok: false, reason: "game-over" };
    const player = state.players[seat];
    if (!player || player.eliminated) return { ok: false, reason: "invalid-move" };

    let next = logged(state, { kind: "concede", seat });
    // A leaver with an open charge pays it from the purse first — including a
    // charge hidden under a trade they offered from the debt floor. The bank
    // inherits what is left, never the debt.
    const openDebt =
      next.phase.t === "debt"
        ? next.phase
        : next.phase.t === "trade" && next.phase.resume.t === "debt"
          ? next.phase.resume
          : null;
    if (openDebt && next.turn === seat) {
      const owed = Math.min(openDebt.amount, next.players[seat]!.cash);
      const creditor = openDebt.creditor;
      next = {
        ...next,
        players: next.players.map((p, s) =>
          s === seat ? { ...p, cash: p.cash - owed } : creditor !== null && s === creditor ? { ...p, cash: p.cash + owed } : p
        ),
      };
    }
    // Estate to the bank: purse to the pot under the jackpot rule, deeds reset.
    const purse = next.players[seat]!.cash;
    next = {
      ...next,
      players: next.players.map((p, s) =>
        s === seat ? { ...p, cash: 0, inJail: false, jailAttempts: 0, jailFreeCards: 0, eliminated: true } : p
      ),
      deeds: next.deeds.map((d) => (d && d.owner === seat ? { owner: null, houses: 0 as const, mortgaged: false } : d)),
      pot: next.rules.freeParkingJackpot ? next.pot + purse : next.pot,
      fell: [...next.fell, seat],
    };

    // Repair a subphase the leaver stood inside of. The hard case is the
    // turner walking mid-auction-they-declined: the bidding continues among
    // the survivors (phase stays), but the table's turn field must already
    // point at a LIVE seat, so the post-auction resume has an owner.
    const turnWasLeavers = next.turn === seat;
    let phase = next.phase;
    if (phase.t === "trade") {
      // The offer dies with either party — no half-swaps, ever. The proposer
      // walking takes their floor too (the turn advances below); the receiver
      // walking hands the floor back to the proposer's interrupted work.
      if (seat === phase.offer.by) {
        next = { ...next, phase: { t: "end" } };
      } else if (seat === phase.offer.to) {
        next = { ...next, phase: phase.resume };
      }
      phase = next.phase;
    }
    if (phase.t === "auction" && phase.bidders.includes(seat)) {
      const bidders = phase.bidders.filter((s) => s !== seat);
      const topBidder = phase.topBidder === seat ? null : phase.topBidder;
      const topBid = phase.topBidder === seat ? 0 : phase.topBid;
      const resume = phase.extra ? "decide" : "end";
      if (bidders.length === 0 || (bidders.length === 1 && topBidder === bidders[0])) {
        next = closeAuction({ ...next, phase: { ...phase, bidders, cursor: 0, topBid, topBidder } }, resume);
      } else {
        // The gavel stays with the SEAT it pointed at; removing a paddle ahead
        // of it slides indexes, not turns.
        const actorBefore = phase.bidders[phase.cursor];
        const cursor =
          actorBefore === seat ? phase.cursor % bidders.length : Math.max(0, bidders.indexOf(actorBefore!));
        next = { ...next, phase: { ...phase, bidders, cursor, topBid, topBidder } };
      }
    }
    if (next.result) {
      return { ok: true, state: next, finished: true, winnerSeat: next.result.winner, reason: next.result.reason };
    }

    // Endings: first exit under the short rule, or a single side remaining.
    const live = liveSeats(next);
    if (live.length === 0) return { ok: false, reason: "invalid-move" };
    const sides = new Set(live.map((s) => this.sideOf!(next, s)));
    if ((next.rules.endOnFirstBankruptcy && next.fell.length === 1) || sides.size <= 1) {
      const done = finish(next, "resign");
      return { ok: true, state: done, finished: true, winnerSeat: done.result!.winner, reason: "resign" };
    }

    const continued = turnWasLeavers
      ? next.phase.t === "auction"
        ? { ...next, turn: nextLive(next.players, seat)! }
        : advanceTurn({ ...next, phase: { t: "end" } })
      : next;
    // The hand-off the exit caused can itself end the table (the rules' round
    // bound), so the verdict is read off the successor here too.
    if (continued.result) return settled(continued, continued.moves);
    if (this.seatOf(continued) === null) return { ok: false, reason: "invalid-move" };
    return { ok: true, state: continued, finished: false, winnerSeat: null };
  },
};

/* ── Hints: what the current actor may legally do ────────────────────────── */

/**
 * Exactly what the board needs to enable buttons and what the soak needs to
 * play legally: the ACTIONS open to the current actor, plus the auction's
 * bid window. The engine above remains the ONLY authority — a hint can be
 * out of date (another move may land first) but can never be wrong about the
 * rules: it is built from the same phase and helpers `applyMove` consults.
 */
export interface EstatesLegalMoves {
  actions: EstatesMove["action"][];
  actor: Seat | null;
  bidMin?: number;
  bidMax?: number;
  /** Deed indexes on which each verb is legal RIGHT NOW, when the verb appears in actions. */
  buildable?: number[];
  sellable?: number[];
  mortgageable?: number[];
  redeemable?: number[];
  /** Seats that may be offered a trade (live, not the actor). */
  tradeableWith?: Seat[];
}

export function estatesLegalMoves(state: EstatesState): EstatesLegalMoves {
  const actor = estates.seatOf(state);
  if (actor === null) return { actions: [], actor: null };
  const player = state.players[actor];
  const phase = state.phase;
  if (!player || player.eliminated) return { actions: [], actor };
  const tradeableWith = liveSeats(state).filter((s) => s !== actor);
  switch (phase.t) {
    case "decide": {
      const actions: EstatesMove["action"][] = [];
      if (!player.inJail) {
        actions.push("roll");
      } else {
        actions.push("roll");
        if (player.cash >= state.rules.jailFine) actions.push("pay-fine");
        if (player.jailFreeCards > 0) actions.push("use-key");
      }
      const buildable = estatesBuildables(state, actor);
      const sellable = estatesSellables(state, actor);
      const mortgageable = estatesMortgageables(state, actor);
      const redeemable = estatesRedeemables(state, actor);
      if (buildable.length) actions.push("build");
      if (sellable.length) actions.push("sell");
      if (mortgageable.length) actions.push("mortgage");
      if (redeemable.length) actions.push("redeem");
      if (tradeableWith.length) actions.push("trade-offer");
      return { actions, actor, buildable, sellable, mortgageable, redeemable, tradeableWith };
    }
    case "offer": {
      const map = mapOf(state);
      const space = map.spaces[phase.space]!;
      const price = "price" in space ? space.price : 0;
      const actions: EstatesMove["action"][] = ["pass"];
      if (player.cash >= price) actions.unshift("buy");
      return { actions, actor };
    }
    case "auction":
      return {
        actions: ["bid", "fold"],
        actor,
        bidMin: Math.max(1, phase.topBid + 1),
        bidMax: Math.max(0, player.cash),
      };
    case "debt": {
      const sellable = estatesSellables(state, actor);
      const mortgageable = estatesMortgageables(state, actor);
      const actions: EstatesMove["action"][] = [];
      if (sellable.length) actions.push("sell");
      if (mortgageable.length) actions.push("mortgage");
      if (tradeableWith.length) actions.push("trade-offer");
      return { actions, actor, sellable, mortgageable, tradeableWith };
    }
    case "trade":
      return { actions: ["trade-answer"], actor };
    case "end": {
      const buildable = estatesBuildables(state, actor);
      const sellable = estatesSellables(state, actor);
      const mortgageable = estatesMortgageables(state, actor);
      const redeemable = estatesRedeemables(state, actor);
      const actions: EstatesMove["action"][] = ["end"];
      if (buildable.length) actions.push("build");
      if (sellable.length) actions.push("sell");
      if (mortgageable.length) actions.push("mortgage");
      if (redeemable.length) actions.push("redeem");
      if (tradeableWith.length) actions.push("trade-offer");
      return { actions, actor, buildable, sellable, mortgageable, redeemable, tradeableWith };
    }
  }
}

/**
 * The turner's own move bankrupted them (their rent, their tax, their
 * mandatory fine): there is nobody left to say "end" for this turn, so the
 * turn hands itself to the next live seat inside the same applied move.
 */
function resumeAfterFall(state: EstatesState): EstatesState {
  return advanceTurn({ ...state, phase: { t: "end" } });
}

/**
 * "Did the move leave the table pointing at a corpse?" — the last gate before
 * a cast is answered.
 *
 * Most actor-killing branches already hand the turn on by themselves (the rent
 * and levy paths inside `resolveLanding` call `resumeAfterFall` the moment
 * their payer falls), so this guard must NOT fire twice: it looks for the one
 * shape that actually dangles — the state's actor is an eliminated seat. That
 * shape is what a movement card can produce: the drawer's card empties the
 * purse mid-landing, `applyCardEffects` breaks out with the phase it started
 * in, and the table is left with a turn nobody can spend. (It is also the
 * frozen 4-seat table the computer soak found — docs/MONOPOLY_AUDIT.md
 * §the-dropped-turn.)
 */
function resumeIfFallen(state: EstatesState, seat: Seat): EstatesState {
  if (state.result || !state.players[seat]?.eliminated) return state;
  const dead =
    state.phase.t === "auction"
      ? state.phase.bidders[state.phase.cursor] === seat
      : state.phase.t === "trade"
        ? state.phase.offer.to === seat
        : state.turn === seat;
  return dead ? resumeAfterFall(state) : state;
}
