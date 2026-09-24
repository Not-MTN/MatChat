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
  estatesRedeemCost,
  type EstatesLegalMoves,
  type EstatesMove,
  type EstatesState,
} from "./engine";
import { mapFor } from "./maps";
import type { EstatesMap, EstatesSpace } from "./types";

/* ── The tiers ───────────────────────────────────────────────────────────── */

interface EstatesProfile {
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
}

const PROFILES: Record<BotMode, EstatesProfile> = {
  easy: {
    reserve: 0,
    appetite: 0.72,
    bidCap: 0.9,
    buildsPerTurn: 1,
    redeemCash: 2500,
    jitter: 0.55,
    accept: 0.9,
  },
  medium: {
    reserve: 150,
    appetite: 1.0,
    bidCap: 1.1,
    buildsPerTurn: 2,
    redeemCash: 1300,
    jitter: 0.28,
    accept: 1.05,
  },
  hard: {
    reserve: 300,
    appetite: 1.18,
    bidCap: 1.35,
    buildsPerTurn: 3,
    redeemCash: 850,
    jitter: 0.12,
    accept: 1.2,
  },
  impossible: {
    reserve: 450,
    appetite: 1.4,
    bidCap: 1.7,
    buildsPerTurn: 4,
    redeemCash: 600,
    jitter: 0,
    accept: 1.4,
  },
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

export const estatesBot: BotStrategy = {
  chooseMove(raw, seat, mode): unknown | null {
    const state = asEstatesState(raw);
    if (!state) return null;
    const hints = estatesLegalMoves(state);
    if (hints.actor !== seat || hints.actions.length === 0) return null;
    const map = mapFor(state.map);
    const player = state.players[seat];
    if (!map || !player) return null;
    const profile = PROFILES[mode] ?? PROFILES.medium;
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
      //    for you. Only a deed that is not part of a complete set is worth
      //    breaking, which is exactly what the hints list leaves open.
      if (cash < 100 && (hints.mortgageable ?? []).length > 0 && !["easy"].includes(mode)) {
        const spare = [...(hints.mortgageable ?? [])]
          .filter((i) => {
            const space = map.spaces[i];
            return space?.kind !== "property" || groupMembers(map, space.group).some((j) => state.deeds[j]?.owner !== seat);
          })
          .sort((a, b) => worthOf(state, map, a, seat) - worthOf(state, map, b, seat))[0];
        if (spare !== undefined) return { action: "mortgage", space: spare };
      }
      if (hints.actions.includes("end")) return { action: "end" };
      return anyLegal(hints);
    }

    return anyLegal(hints);
  },
};
