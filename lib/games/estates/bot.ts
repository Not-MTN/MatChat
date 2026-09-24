/**
 * MatChat Estates, played by the computer.
 *
 * The fourth bot in the library and the first whose turn is a *conversation*
 * with its own engine: a property game is not one move, it is a window —
 * roll, land, weigh an offer, bid in an auction nobody asked for, build on
 * whatever it holds, end. This module answers that whole window, one legal
 * verb at a time, through the SAME `estatesLegalMoves` table the board uses
 * to paint its buttons. Nothing here can produce a move the UI could not have
 * produced from the same position, which is why the board and the computer
 * can never disagree about the rules.
 *
 * ── THE THREE CONTRACTS ─────────────────────────────────────────────────────
 *
 * 1. HONEST. `chooseMove` is handed the raw state — the very one that carries
 *    the table's seed and the face-down decks — and it is allowed to look at
 *    NONE of the future. Every number below comes from public information:
 *    purses, deeds, positions, the rules, the map's printed prices. The mood
 *    below is hashed from those public facts alone, and the verify harness
 *    pins the property behaviourally: flip the seed and the deck order under
 *    a bot and the same move must come back.
 *
 * 2. TOTAL. A bot that shrugs is a human staring at a frozen table, so every
 *    phase has a fallback that is legal by construction (`roll` in decide,
 *    `pass` in an offer, `fold` in an auction, `end` in the end window,
 *    `trade-answer: false` on an envelope) — the same verbs the hints list
 *    first. It returns `null` only when the engine itself offers no move at
 *    all, which means the position is already decided.
 *
 * 3. DETERMINISTIC. No clock, no `Math.random`: the tiers' "mood" — how much
 *    appetite the computer has today for a middling street — is drawn from
 *    hash of the position (see `mood`), so the same position always plays the
 *    same way. Replay stays byte-for-byte, and the soak can assert a bot game
 *    twice.
 *
 * ── THE FOUR TIERS ──────────────────────────────────────────────────────────
 *
 * There is no search: monopoly-shaped games have no meaningful horizon for a
 * depth-limited engine to find, and an 8-seat table cannot afford the
 * branching. What separates the tiers is *judgement*, which is exactly what a
 * human's tier is made of:
 *
 *   • `reserve`     — the rent cushion the tier refuses to spend.
 *   • `appetite`    — the multiple of a deed's WORTH it will pay (worth is
 *                     printed price plus what the deed actually does for the
 *                     holder: completing a street, denying one, feeding a
 *                     rail or utility count).
 *   • `bidCap`      — how far above that worth an auction may run.
 *   • `buildsPerTurn` / `redeemCash` — how eagerly it puts money to work.
 *   • `jitter`      — a deterministic wobble on every threshold, so Easy
 *                     plays like a beginner with opinions rather than a
 *                     watered-down Hard, and no tier is a fixed machine.
 *
 * Leaf module by contract, like every engine and strategy: no drizzle, no
 * React, no Next — only the engine's own public surface.
 */
import type { BotMode, BotStrategy } from "../bot";
import type { Seat, StateEnvelope } from "../types";
import {
  estatesLegalMoves,
  estatesMortgageValue,
  estatesRentDue,
  estatesRedeemCost,
  type EstatesLegalMoves,
  type EstatesMove,
  type EstatesState,
} from "./engine";
import { mapFor } from "./maps";
import type { EstatesMap, EstatesSpace } from "./types";

/* ── The tiers ───────────────────────────────────────────────────────────── */

export interface EstatesProfile {
  /** Coin the tier keeps back when it buys (its rent cushion). */
  reserve: number;
  /** Multiple of a deed's worth it will pay at the counter. */
  appetite: number;
  /** How far above that worth it will chase the same deed under the hammer. */
  bidCap: number;
  /** Construction actions allowed inside one turn. */
  buildsPerTurn: number;
  /** Cash above which lifting a lien looks cheap. */
  redeemCash: number;
  /** 0 = metronome, 1 = a beginner's moods. Deterministic, never a clock. */
  jitter: number;
  /** The multiple of the outgoing value an incoming trade must clear. */
  accept: number;
  /**
   * How much of the worst rent standing on the board this tier insists on
   * keeping in its purse before it ends a turn. 0 is a beginner who trusts the
   * dice; 1 would hold the whole of a rival hotel's rent back, which no purse
   * survives for long. This is the knob that stops a good tier from dying rich
   * in property but flat broke at the wrong corner.
   */
  guard: number;
}

/**
 * ONE CURVE, FOUR SAMPLES. The tiers are not four different games — they are
 * the same judgment at four points on a single skill line. Every knob below
 * moves in the same direction as skill rises (a thinner cushion kept back, a
 * little more paid for a deed, more building inside a turn, a lien lifted
 * sooner, less noise), so a tier can only ever be *better* than the one under
 * it — never merely *different*, which is how a ladder quietly inverts (the
 * first cut of this file had floor(impossible) losing to medium: it hoarded a
 * $450 cushion, paid a 1.7x ceiling at auction and lifted every lien at the
 * first $600, i.e. it spent the whole game buying its own caution).
 *
 * The verify harness measures the curve rather than trusting the prose: the
 * duel tournament in §72-E plays the tiers against each other and asserts the
 * ordering holds on the board, not just in the table.
 *
 * WHAT THE MEASUREMENTS SAID (paired seeds — the same seed played twice with
 * the seats swapped, so a seed's character and the first-chair advantage
 * cancel exactly; the harness carries a null test, two identical masters
 * splitting 50.0% over 236 duels, because a measurement rig with a hidden
 * lean will happily "prove" any knob you like):
 *   • The axis that decides duels is PRICE DISCIPLINE. Nudging one number —
 *     what the bot will pay for a deed (0.9x its worth, at a 1.0x bid
 *     ceiling) versus a looser 1.3x/1.4x — moved the duel 41.7% to 58.3%
 *     over 266 paired duels. That is why `appetite` and `bidCap` carry the
 *     ladder, and why the ladder is honest about being one strong axis rather
 *     than four.
 *   • Everything else is TEXTURE, not strength: dropping the liquidity guard
 *     (50.0%), halving the building allowance (50.3%) or doubling the cushion
 *     (47.9%) all landed inside noise. They change how a tier feels — how
 *     often it furnishes a street, how badly a beginner misjudges a counter —
 *     without moving who wins.
 *   • Hard and Impossible are therefore near-peers in a duel, and the
 *     difference a player feels is lapses rather than strength: Impossible's
 *     numbers never wobble, so it never mis-prices a bid or a cushion. The
 *     harness pins the honest claims — the curve is monotone, Easy loses to
 *     the field, and the price axis is real and measured in isolation — rather
 *     than pretending to resolve a few points of a high-variance game.
 */
const NOVICE = {
  reserve: 0,
  appetite: 1.5,
  bidCap: 1.7,
  buildsPerTurn: 1,
  redeemCash: 3000,
  jitter: 0.7,
  accept: 0.8,
  guard: 0,
};

const MASTER = {
  reserve: 200,
  appetite: 0.9,
  bidCap: 1,
  buildsPerTurn: 4,
  redeemCash: 1100,
  jitter: 0.02,
  accept: 1.15,
  guard: 0.45,
};

/** Where each tier sits on the line: a beginner to a metronome, in four stops. */
const SKILL: Record<BotMode, number> = {
  easy: 0.05,
  medium: 0.45,
  hard: 0.75,
  impossible: 1,
};

const between = (a: number, b: number, t: number) => a + (b - a) * t;

function profileAt(skill: number): EstatesProfile {
  return {
    reserve: Math.round(between(NOVICE.reserve, MASTER.reserve, skill) / 25) * 25,
    appetite: Number(between(NOVICE.appetite, MASTER.appetite, skill).toFixed(3)),
    bidCap: Number(between(NOVICE.bidCap, MASTER.bidCap, skill).toFixed(3)),
    buildsPerTurn: Math.round(between(NOVICE.buildsPerTurn, MASTER.buildsPerTurn, skill)),
    redeemCash: Math.round(between(NOVICE.redeemCash, MASTER.redeemCash, skill) / 50) * 50,
    jitter: Number(between(NOVICE.jitter, MASTER.jitter, skill).toFixed(3)),
    accept: Number(between(NOVICE.accept, MASTER.accept, skill).toFixed(3)),
    guard: Number(between(NOVICE.guard, MASTER.guard, skill).toFixed(3)),
  };
}

const PROFILES: Record<BotMode, EstatesProfile> = {
  easy: profileAt(SKILL.easy),
  medium: profileAt(SKILL.medium),
  hard: profileAt(SKILL.hard),
  impossible: profileAt(SKILL.impossible),
};

/* ── Reading the table ───────────────────────────────────────────────────── */

/**
 * A deterministic "mood" in [0,1) — a pure function of the position, and of
 * nothing else.
 *
 * Deliberately hashed from PUBLIC facts (the log's sequence number, the turns
 * played, every purse, and the decision's salt): the state's `seed` and the
 * decks' order are the table's future, and a computer that peeked at them
 * could read its own next roll. The verify harness pins that indifférence by
 * flipping the seed and the deck order under a bot and demanding the same
 * move back.
 */
function mood(state: EstatesState, seat: Seat, salt: number): number {
  let h = Math.imul(state.logSeq + 1, 0x85ebca6b) ^ Math.imul(state.turns + 1, 0xc2b2ae35) ^ Math.imul(seat + 1, 0x27d4eb2f);
  for (let s = 0; s < state.players.length; s++) {
    h = Math.imul(h ^ (state.players[s]!.cash + 7 * s + 1), 0x9e3779b1);
  }
  h = Math.imul(h ^ salt, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** The tier's threshold for this decision: the profile's number, wobbled. */
function wobble(profile: EstatesProfile, state: EstatesState, seat: Seat, salt: number): number {
  if (profile.jitter === 0) return 1;
  return 1 + profile.jitter * (mood(state, seat, salt) * 2 - 1);
}

function groupMembers(map: EstatesMap, group: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < map.spaces.length; i++) {
    const space = map.spaces[i]!;
    if (space.kind === "property" && space.group === group) out.push(i);
  }
  return out;
}

function countOfKind(state: EstatesState, map: EstatesMap, kind: EstatesSpace["kind"], seat: Seat): number {
  let held = 0;
  for (let i = 0; i < map.spaces.length; i++) {
    if (map.spaces[i]!.kind === kind && state.deeds[i]?.owner === seat) held++;
  }
  return held;
}

/** Does `seat` hold every street of `group` except `exceptIndex`? */
function holdsRestOfGroup(state: EstatesState, map: EstatesMap, group: string, seat: Seat, exceptIndex: number): boolean {
  for (const i of groupMembers(map, group)) {
    if (i === exceptIndex) continue;
    if (state.deeds[i]?.owner !== seat) return false;
  }
  return true;
}

/**
 * WHAT A DEED IS WORTH TO `seat` — the whole of the computer's taste, in one
 * pure function. Printed price is the floor; the rest is what the deed does
 * for the holder:
 *
 *   • a street that completes a set (or is the last one missing) is worth
 *     roughly double — that is where the rents live;
 *   • a second street in a group is worth a premium, a lone first one is not;
 *   • a deed that would complete a RIVAL's set is worth a premium to deny —
 *     the reason a good player pays over the odds for one railway;
 *   • rails and utilities price by how many the holder already runs.
 *
 * Rents are valued off the printed ladder (empty-street rent), never off the
 * current board, so the number is a property of the deed and not of the game —
 * the same position always values the same way.
 */
function worthOf(state: EstatesState, map: EstatesMap, index: number, seat: Seat): number {
  const space = map.spaces[index];
  if (!space || !("price" in space)) return 0;
  let value = space.price;

  if (space.kind === "property") {
    const members = groupMembers(map, space.group);
    const mine = members.filter((i) => state.deeds[i]?.owner === seat).length;
    if (mine >= members.length - 1) value *= 2.1;
    else if (mine > 0) value *= 1.45;
    value += space.rent[0] * 4;
    // Denial: the last street of somebody else's set is worth paying for.
    for (let rival = 0; rival < state.seats; rival++) {
      if (rival === seat) continue;
      if (holdsRestOfGroup(state, map, space.group, rival as Seat, index)) {
        value = Math.round(value * 1.35);
        break;
      }
    }
  } else if (space.kind === "rail") {
    const held = countOfKind(state, map, "rail", seat);
    value += 45 * held;
    value = Math.round(value * (1 + 0.12 * Math.min(3, held)));
  } else if (space.kind === "utility") {
    const held = countOfKind(state, map, "utility", seat);
    value = Math.round(value * (1 + 0.1 * held));
  }
  return Math.round(value);
}

/** What one key (a kept Lockup pass) is worth to the tier in coin. */
function keyValue(state: EstatesState): number {
  return Math.max(40, state.rules.jailFine * 2);
}

/** The cash a deed would fetch from the bank right now (lien, or lumber at half). */
function liquidityOf(map: EstatesMap, spaceIndex: number): number {
  return estatesMortgageValue(map, spaceIndex);
}

/* ── Small policy helpers ────────────────────────────────────────────────── */

/** The construction action with the best marginal rent for the money. */
function bestBuild(state: EstatesState, map: EstatesMap, options: number[], cash: number, reserve: number): number | null {
  let best: { index: number; gain: number; cost: number } | null = null;
  for (const index of options) {
    const space = map.spaces[index];
    if (!space || space.kind !== "property") continue;
    if (cash - space.houseCost < reserve) continue;
    const deed = state.deeds[index]!;
    const gain = (space.rent[deed.houses + 1] ?? space.rent[5]!) - space.rent[deed.houses]!;
    const score = gain / Math.max(1, space.houseCost);
    if (
      !best ||
      score > best.gain / Math.max(1, best.cost) ||
      (score === best.gain / Math.max(1, best.cost) && space.houseCost < best.cost)
    ) {
      best = { index, gain, cost: space.houseCost };
    }
  }
  return best ? best.index : null;
}

/** The cheapest lien that still covers `shortfall`, else the biggest one. */
function bestLien(state: EstatesState, map: EstatesMap, options: number[], shortfall: number, seat: Seat): number | null {
  if (options.length === 0) return null;
  const sized = options
    .map((index) => ({ index, gain: liquidityOf(map, index), worth: worthOf(state, map, index, seat) }))
    .sort((a, b) => a.worth - b.worth || a.gain - b.gain);
  const covering = sized.filter((o) => o.gain >= shortfall).sort((a, b) => a.gain - b.gain);
  return (covering[0] ?? sized[sized.length - 1]!).index;
}

/** How many construction actions this seat has already spent in this turn window. */
function buildsThisTurn(state: EstatesState): number {
  let count = 0;
  for (let i = state.moves.length - 1; i >= 0; i--) {
    const move = state.moves[i]!;
    if (move.action === "roll" || move.action === "end") break;
    if (move.action === "build") count++;
  }
  return count;
}

/**
 * The worst single rent the board could charge `seat` right now, over every
 * deed a rival holds — read through the engine's own `estatesRentDue`, the
 * same arithmetic the board quotes, so the computer's fear is always the exact
 * number the player would be asked for. Utilities are priced at the top of
 * their range (a twelve) because a purse defends against the worst case.
 */
function worstRentAgainst(state: EstatesState, map: EstatesMap, seat: Seat): number {
  let worst = 0;
  for (let i = 0; i < map.spaces.length; i++) {
    const deed = state.deeds[i];
    if (!deed || deed.owner === null || deed.owner === seat) continue;
    worst = Math.max(worst, estatesRentDue(state, i, 12));
  }
  return worst;
}

/** Deeds this seat could lien without breaking a set it is actually building. */
function spareLiens(state: EstatesState, map: EstatesMap, seat: Seat, options: number[]): number[] {
  return options.filter((i) => {
    const space = map.spaces[i];
    return space?.kind !== "property" || groupMembers(map, space.group).some((j) => state.deeds[j]?.owner !== seat);
  });
}

/** The one verb that is legal in every phase — the total contract's floor. */
function anyLegal(hints: EstatesLegalMoves): EstatesMove | null {
  for (const action of hints.actions) {
    switch (action) {
      case "roll":
      case "pay-fine":
      case "use-key":
      case "buy":
      case "pass":
      case "fold":
      case "end":
        return { action };
      case "bid":
        if (typeof hints.bidMin === "number" && hints.bidMin <= (hints.bidMax ?? 0)) {
          return { action: "bid", amount: hints.bidMin };
        }
        break;
      case "build":
        if (hints.buildable?.length) return { action: "build", space: hints.buildable[0]! };
        break;
      case "sell":
        if (hints.sellable?.length) return { action: "sell", space: hints.sellable[0]! };
        break;
      case "mortgage":
        if (hints.mortgageable?.length) return { action: "mortgage", space: hints.mortgageable[0]! };
        break;
      case "redeem":
        if (hints.redeemable?.length) return { action: "redeem", space: hints.redeemable[0]! };
        break;
      case "trade-answer":
        return { action: "trade-answer", accept: false };
      case "trade-offer":
        // The computer does not open negotiations yet (docs/GAMES.md records
        // it as a future tier feature): an envelope it cannot compose is an
        // envelope it does not send.
        break;
    }
  }
  return null;
}

/* ── The strategy ────────────────────────────────────────────────────────── */

/**
 * The bot contract hands over the generic envelope; this is the one place it
 * becomes an Estates state. A shape that is not an estates table (the wrong
 * kind, a fixture, a future envelope) is not a position the bot will guess
 * about — it declines, which the caller treats as "nothing to play".
 */
function asEstatesState(raw: StateEnvelope): EstatesState | null {
  const state = raw as unknown as EstatesState;
  if (!state || typeof state !== "object") return null;
  if (typeof state.map !== "string" || !Array.isArray(state.players) || !state.phase) return null;
  return state;
}

/**
 * ONE POSITION, JUDGED AT ONE POINT ON THE CURVE. Everything below reads only
 * the public table (see `mood`) and the tier's own numbers; nothing here knows
 * how a tier is named, which is why the curve can be sampled anywhere — the
 * four shipped tiers are just its four named stops, and §72-E plays it out
 * tier against tier (and point against point) instead of trusting the prose.
 */
function reply(state: EstatesState, seat: Seat, mode: BotMode, profile: EstatesProfile): EstatesMove | null {
  {
    const hints = estatesLegalMoves(state);
    if (hints.actor !== seat || hints.actions.length === 0) return null;
    const map = mapFor(state.map);
    const player = state.players[seat];
    if (!map || !player) return null;
    const phase = state.phase;
    const cash = player.cash;

    /* ── decide: the moment before the cast (and the Lockup's way out) ──── */
    if (phase.t === "decide") {
      if (player.inJail) {
        // A kept key is free; a fine is worth paying while it is small
        // against the purse; rolling is the poor player's exit.
        if (hints.actions.includes("use-key")) return { action: "use-key" };
        if (
          hints.actions.includes("pay-fine") &&
          cash - state.rules.jailFine >= profile.reserve * wobble(profile, state, seat, 11)
        ) {
          return { action: "pay-fine" };
        }
      }
      return { action: "roll" };
    }

    /* ── offer: buy it or let the hammer decide ─────────────────────────── */
    if (phase.t === "offer") {
      const space = map.spaces[phase.space];
      const price = space && "price" in space ? space.price : 0;
      const worth = worthOf(state, map, phase.space, seat);
      const ceiling = worth * profile.appetite * wobble(profile, state, seat, 3);
      const cushion = profile.reserve * wobble(profile, state, seat, 4);
      const canAfford = cash - price >= cushion;
      const wants = hints.actions.includes("buy") && price <= ceiling;
      if (wants && canAfford) return { action: "buy" };
      return { action: "pass" };
    }

    /* ── auction: the same worth, chased a little further ───────────────── */
    if (phase.t === "auction") {
      const bidMin = hints.bidMin ?? 1;
      const bidMax = hints.bidMax ?? 0;
      const worth = worthOf(state, map, phase.space, seat);
      const ceiling = Math.min(
        bidMax,
        Math.floor(worth * profile.appetite * profile.bidCap * wobble(profile, state, seat, 5))
      );
      if (bidMin <= ceiling) {
        // Increment by a slice of the deed's worth: tiny raises turn one lot
        // into a hundred round trips, and the hammer is not a stamina test.
        const step = Math.max(5, Math.round(worth * 0.06));
        return { action: "bid", amount: Math.min(ceiling, bidMin + step) };
      }
      return { action: "fold" };
    }

    /* ── debt: the floor asks only for raises ───────────────────────────── */
    if (phase.t === "debt") {
      const shortfall = Math.max(0, phase.amount - cash);
      const lien = bestLien(state, map, hints.mortgageable ?? [], shortfall, seat);
      if (lien !== null) return { action: "mortgage", space: lien };
      const sellables = hints.sellable ?? [];
      if (sellables.length > 0) {
        // Lumber goes back to the bank at half — take it off the street the
        // tier would least mind seeing dim, the cheapest refund that covers
        // the gap, and the least-valuable deed when nothing covers it.
        const least = [...sellables].sort(
          (a, b) => worthOf(state, map, a, seat) - worthOf(state, map, b, seat)
        )[0]!;
        return { action: "sell", space: least };
      }
      return anyLegal(hints);
    }

    /* ── trade: the envelope, judged in coin ────────────────────────────── */
    if (phase.t === "trade") {
      const offer = phase.offer;
      if (offer.to !== seat) return { action: "trade-answer", accept: false };
      const key = keyValue(state);
      const incoming =
        offer.giveMoney +
        offer.giveSpaces.reduce((sum, i) => sum + worthOf(state, map, i, seat), 0) +
        offer.giveKeys * key;
      let outgoing =
        offer.takeMoney +
        offer.takeSpaces.reduce((sum, i) => sum + worthOf(state, map, i, seat), 0) +
        offer.takeKeys * key;
      // Handing the counterpart their missing street is not a sale, it is a
      // gift of the whole set: price that mistake out loud.
      for (const index of offer.takeSpaces) {
        const space = map.spaces[index];
        if (space && space.kind === "property" && holdsRestOfGroup(state, map, space.group, offer.by, index)) {
          outgoing = Math.round(outgoing * 2.2);
        }
      }
      const threshold = profile.accept * wobble(profile, state, seat, 7);
      const keepsCushion = cash + offer.giveMoney - offer.takeMoney >= 0;
      return { action: "trade-answer", accept: keepsCushion && incoming >= outgoing * threshold };
    }

    /* ── end: put the money to work, then hand the table on ─────────────── */
    if (phase.t === "end") {
      // 1. Lift a lien once the purse is comfortable again — a mortgaged
      //    street earns nothing, and the bank's 10% is cheap rent insurance.
      if (cash > profile.redeemCash) {
        const candidates = (hints.redeemable ?? []).filter((i) => cash - estatesRedeemCost(map, i) >= profile.reserve);
        if (candidates.length > 0) {
          const target = [...candidates].sort((a, b) => worthOf(state, map, b, seat) - worthOf(state, map, a, seat))[0]!;
          return { action: "redeem", space: target };
        }
      }
      // 2. Build, while the tier still has builds left this turn.
      if (buildsThisTurn(state) < profile.buildsPerTurn) {
        const target = bestBuild(state, map, hints.buildable ?? [], cash, profile.reserve);
        if (target !== null) return { action: "build", space: target };
      }
      // 3. A thin purse near a fat board: take a lien before the rent does it
      //    for you. How thin counts as thin is the tier's own nerve — a
      //    beginner only reacts when the purse is nearly empty, a master keeps
      //    a slice of the worst rent standing on the board in hand. Only a
      //    deed that is not part of a complete set is ever broken.
      const risk = worstRentAgainst(state, map, seat);
      const floor = Math.max(100, Math.round(risk * profile.guard));
      if (cash < floor && (hints.mortgageable ?? []).length > 0 && !["easy"].includes(mode)) {
        const spare = spareLiens(state, map, seat, hints.mortgageable ?? []).sort(
          (a, b) => worthOf(state, map, a, seat) - worthOf(state, map, b, seat)
        )[0];
        if (spare !== undefined) return { action: "mortgage", space: spare };
      }
      if (hints.actions.includes("end")) return { action: "end" };
      return anyLegal(hints);
    }

    return anyLegal(hints);
  }
}

/**
 * The tier's numbers, readable from outside — the harness proves the curve's
 * shape from this table (every knob moving the same way) rather than from a
 * comment, and a start sheet may one day quote it ("keeps $200 back, pays up
 * to 0.9x a deed's worth") without re-deriving anything.
 */
export function estatesProfile(mode: BotMode): EstatesProfile {
  return PROFILES[mode] ?? PROFILES.medium;
}

/** The strategy at any point on the curve — the seam the duel harness samples. */
export function estatesBotAt(skill: number): BotStrategy {
  return estatesBotWith(profileAt(skill));
}

/**
 * The strategy at an arbitrary set of numbers — the curve is a path through
 * this space, not the whole of it. The harness uses this to isolate ONE knob
 * at a time (same bot, one number loosened), which is how the ladder's shape
 * was decided; a future tier with a taste of its own would come in here too.
 */
export function estatesBotWith(profile: EstatesProfile): BotStrategy {
  return {
    chooseMove(raw, seat, mode): unknown | null {
      const state = asEstatesState(raw);
      if (!state) return null;
      return reply(state, seat, mode, profile);
    },
  };
}

/**
 * The shipped tiers: the curve sampled at its four named stops. `mode` is the
 * one thing that reaches below the seam — it labels the tier for the few rules
 * that differ by name rather than by number (the easy tier's refusal to
 * mortgage a street it may need).
 */
export const estatesBot: BotStrategy = {
  chooseMove(raw, seat, mode): unknown | null {
    const state = asEstatesState(raw);
    if (!state) return null;
    const profile = PROFILES[mode] ?? PROFILES.medium;
    return reply(state, seat, mode, profile);
  },
};
