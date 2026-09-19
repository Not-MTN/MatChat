import { z } from "zod";
import {
  GAME_STATE_VERSION,
  otherSeat,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/* ── THE RULES THIS IMPLEMENTS ────────────────────────────────────────────────
 * Hokm (حکم, "command") is Iran's national trick-taking game, and the word is
 * Persian for the trump suit one player commands each hand. Both variants here
 * follow the published rules (pagat.com/whist/hokm.html, which the other
 * write-ups restate):
 *
 *   FOUR PLAYERS — two fixed partnerships, seats 0+2 against seats 1+3. Cards
 *   are flipped one at a time until an Ace shows; that player is the HÂKEM for
 *   the hand. The hâkem looks at their first five cards and names the trump
 *   suit; everybody is then dealt up to thirteen. The hâkem leads, everybody
 *   follows suit when they can, the highest trump takes the trick and otherwise
 *   the highest card of the suit led does. The first team to seven tricks wins
 *   the hand: one point — or two for a KOT, the hâkem's team taking the first
 *   seven tricks while the opponents take none — or three for HÂKEM KOTI, the
 *   opponents doing it to the hâkem. First team to seven points wins the match.
 *   If the hâkem's team wins the hand, the hâkem and the dealer both stay; if
 *   it loses, the hâkem becomes the dealer and the player to the hâkem's RIGHT
 *   is the next hâkem.
 *
 *   TWO PLAYERS — five cards each, the hâkem names trump, then discards three
 *   of them (the opponent discards two), and the two alternate drawing from the
 *   forty-two-card stock: look at the top card and either keep it (the next one
 *   goes face down to the pile) or throw it and keep the second, which is
 *   compulsory. Each ends with thirteen cards, then thirteen tricks, first to
 *   seven wins the hand with the same kot scoring, and the hâkem keeps the rank
 *   only by winning the hand.
 *
 * ── THREE DELIBERATE ADAPTATIONS, AND WHY ────────────────────────────────────
 * 1. PARTNERSHIPS ARE FIXED BY SEAT. At a real table the second Ace names the
 *    hâkem's partner and players physically change seats so partners sit
 *    opposite. Here a seat is a user id assigned when the invite was sent, so
 *    the partnerships stay 0+2 against 1+3 for the whole match and the Ace flip
 *    chooses only the first hâkem — the rotation rules then move the rank
 *    around the table, which is what an online Hokm table does.
 * 2. THE FLIPPED CARDS GO BACK. The Ace hunt reads cards off the top; real
 *    players gather them and reshuffle before dealing, and so does this engine
 *    (the flip is a read, not a removal), so every hand is dealt from a full
 *    fifty-two.
 * 3. THE DRAW IS ONE DECISION, NOT TWO MOVES. In the two-player game the drawer
 *    looks at the top card and gambles on it before seeing the second one — the
 *    published rules are explicit that keeping the first card can cost you the
 *    better one. The engine keeps that gamble (the offer is ONE card, and
 *    "pass" is irrevocable) and reports what the second card was in
 *    `lastReveal`, so the board can say what you missed without spending a turn
 *    on a choice that was never there.
 *
 * ── RANDOMNESS AND REPLAY ────────────────────────────────────────────────────
 * A deal is a shuffle, so it has to come from somewhere. It comes from `seed`,
 * which `initialState()` mints once and STORES in the state: the server keeps
 * the authoritative snapshot, and `moves` folded over that same seed reproduce
 * it byte for byte. The alternative is what this engine used to do — one fixed
 * shuffle, rotated by the hand number — which dealt the same first hand to
 * every Hokm game ever created and the same fifty-two cards, shifted by one, to
 * every hand after it. Dealing is not a security boundary (each viewer is
 * handed only their own hand; see `redact`), but a deck that never changes is
 * not a card game.
 */

/* ── Cards ─────────────────────────────────────────────────────────────────── */

export type Suit = 0 | 1 | 2 | 3;
/** rank 2..14, where 14 is the Ace — the highest card of every suit. */
export type HokmCard = { suit: Suit; rank: number };

const SUITS: readonly Suit[] = [0, 1, 2, 3];
const ACE = 14;

function deck52(): HokmCard[] {
  const cards: HokmCard[] = [];
  for (const suit of SUITS) for (let rank = 2; rank <= ACE; rank++) cards.push({ suit, rank });
  return cards;
}

/** A small deterministic PRNG (mulberry32): one seed, one deal, every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates, in place, from the engine's own stream. */
function shuffle(cards: HokmCard[], rand: () => number): HokmCard[] {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

/** A seed for a fresh deal. The server mints it; the state keeps it. */
function randomSeed(): number {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0] >>> 0;
}

/** The next hand's seed: derived, not re-rolled, so a replay stays exact. */
function nextSeed(seed: number, hand: number): number {
  return (seed ^ Math.imul(hand + 1, 0x9e3779b9)) >>> 0;
}

/* ── Shared trick rules ────────────────────────────────────────────────────── */

type TrickEntry = { seat: Seat; card: HokmCard };

function sameCard(a: HokmCard, b: HokmCard): boolean {
  return a.suit === b.suit && a.rank === b.rank;
}

/** Follow suit if you can; otherwise anything, including a trump. */
function canPlay(hand: HokmCard[], card: HokmCard, led: Suit | null): boolean {
  if (!hand.some((c) => sameCard(c, card))) return false;
  return led === null || card.suit === led || !hand.some((c) => c.suit === led);
}

/**
 * Who takes a completed trick: the highest trump if any was played, otherwise
 * the highest card of the suit led. A card that is neither can never win, so
 * the running best simply survives it.
 */
function trickWinner(trick: TrickEntry[], trump: Suit, led: Suit): Seat {
  return trick.reduce((best, entry) => {
    const b = best.card;
    const c = entry.card;
    const cTrump = c.suit === trump;
    const bTrump = b.suit === trump;
    if (cTrump !== bTrump) return cTrump ? entry : best;
    if (!cTrump && c.suit !== led) return best;
    if (!bTrump && b.suit !== led) return entry;
    return c.rank > b.rank ? entry : best;
  }).seat;
}

/**
 * The hâkem hunt: one card at a time around the table until an Ace shows. The
 * deal is anticlockwise, so the seats are walked in turn order. Unreachable
 * fallback to seat 0 — a deck holds four aces, so the loop always returns.
 */
function firstHakem(flipped: HokmCard[], seats: number): Seat {
  for (let i = 0; i < flipped.length; i++) if (flipped[i].rank === ACE) return (i % seats) as Seat;
  return 0;
}

function nextSeatIn(seat: Seat, seats: number): Seat {
  return ((seat + 1) % seats) as Seat;
}
function prevSeatIn(seat: Seat, seats: number): Seat {
  return ((seat + seats - 1) % seats) as Seat;
}

/** One hand's outcome, kept for the scoreboard rather than replayed. */
export type HandRecord = {
  hand: number;
  /** The seat (2p) or team (4p) that took the hand. */
  winner: number;
  tricks: [number, number];
  points: number;
  kot: "none" | "kot" | "koti";
  hakem: Seat;
};

const cardSchema = z.object({
  suit: z.number().int().min(0).max(3),
  rank: z.number().int().min(2).max(14),
});

/* ══ FOUR-PLAYER HOKM ═══════════════════════════════════════════════════════ */

export type HokmState = StateEnvelope & {
  /** The deal seed: the whole match's randomness, in one number. */
  seed: number;
  phase: "choose-trump" | "play";
  hakem: Seat;
  dealer: Seat;
  trump: Suit | null;
  /** Four hands, indexed by seat. Private — see `redact`. */
  hands: HokmCard[][];
  /** The thirty-two cards dealt once trump is named. Private until then. */
  stock: HokmCard[];
  trick: TrickEntry[];
  ledSuit: Suit | null;
  turn: Seat;
  /** Tricks taken THIS hand, by team (seat % 2). */
  tricks: [number, number];
  /** Match score, by team. First to seven wins. */
  score: [number, number];
  handNo: number;
  /** Tricks completed in the match — the board's "something new happened" key. */
  trickNo: number;
  lastTrick: { winner: Seat; cards: TrickEntry[]; hand: number } | null;
  handLog: HandRecord[];
  moves: HokmMove[];
  /**
   * Public counts, stamped on by `redact` for the board to draw: how many cards
   * each seat holds and how thick the stock is. Card counts are table
   * information at a real game; the cards themselves are not. Absent from the
   * stored state — the rules never read them.
   */
  handSizes?: number[];
  stockSize?: number;
};

export const hokmMoveSchema = z
  .strictObject({
    action: z.enum(["trump", "play"]),
    suit: z.number().int().min(0).max(3).optional(),
    card: cardSchema.optional(),
  })
  .superRefine((move, ctx) => {
    if (move.action === "trump" && move.suit === undefined) {
      ctx.addIssue({ code: "custom", path: ["suit"], message: "naming trump needs a suit" });
    }
    if (move.action === "play" && move.card === undefined) {
      ctx.addIssue({ code: "custom", path: ["card"], message: "playing needs a card" });
    }
  });
export type HokmMove = z.infer<typeof hokmMoveSchema>;

/** Deal five to each from a fresh shuffle, starting with the hâkem. */
function dealFour(seed: number, forcedHakem?: Seat): { hakem: Seat; hands: HokmCard[][]; stock: HokmCard[] } {
  const rand = mulberry32(seed);
  // The Ace hunt reads the top of one shuffle; the deal comes from another.
  const hakem = forcedHakem ?? firstHakem(shuffle(deck52(), rand), 4);
  const cards = shuffle(deck52(), rand);
  const hands: HokmCard[][] = [[], [], [], []];
  for (let i = 0; i < 20; i++) hands[(Number(hakem) + i) % 4].push(cards[i]);
  return { hakem, hands, stock: cards.slice(20) };
}

/** The rest of the deal: two rounds of four-card packets, so all hold thirteen. */
function finishFourDeal(hands: HokmCard[][], stock: HokmCard[], hakem: Seat): { hands: HokmCard[][]; stock: HokmCard[] } {
  const dealt = hands.map((h) => [...h]);
  const rest = [...stock];
  for (let round = 0; round < 2; round++) {
    for (let s = 0; s < 4; s++) {
      const seat = (Number(hakem) + s) % 4;
      for (let k = 0; k < 4 && rest.length; k++) dealt[seat].push(rest.shift()!);
    }
  }
  return { hands: dealt, stock: rest };
}

export const hokm: GameEngine<HokmState, HokmMove> = {
  kind: "hokm",
  label: "Hokm",
  icon: "🃏",
  moveSchema: hokmMoveSchema,
  /** A thirteen-hand match with every move recorded: ~40 KB, ceiling 64. */
  maxStateBytes: 65_536,
  /** Four seats, two partnerships — the only kind that fills the table. */
  seats: 4,
  /** Seats 0 and 2 play together; seats 1 and 3 play together. */
  sideOf(_state, seat) {
    return seat % 2;
  },

  initialState(seed = randomSeed()): HokmState {
    const { hakem, hands, stock } = dealFour(seed);
    return {
      v: GAME_STATE_VERSION,
      result: null,
      seed,
      phase: "choose-trump",
      hakem,
      // The dealer is the player to the hâkem's left — the next to act, and so
      // always from the opposing partnership.
      dealer: nextSeatIn(hakem, 4),
      trump: null,
      hands,
      stock,
      trick: [],
      ledSuit: null,
      turn: hakem,
      tricks: [0, 0],
      score: [0, 0],
      handNo: 1,
      trickNo: 0,
      lastTrick: null,
      handLog: [],
      moves: [],
    };
  },

  seatOf(state) {
    return state.result ? null : state.turn;
  },

  /**
   * Hands are the whole private game, and during the trump call only the hâkem
   * is even allowed to look at theirs: the others pick their five cards up
   * after the suit is named. Everything else in the state — the trick on the
   * table, the score, whose turn it is — is public.
   */
  redact(state, viewer) {
    const hands = state.hands.map((hand, seat) => {
      if (seat !== viewer) return [];
      return state.phase === "choose-trump" && seat !== state.hakem ? [] : hand;
    });
    return {
      ...state,
      hands,
      stock: [],
      handSizes: state.hands.map((hand) => hand.length),
      stockSize: state.stock.length,
    };
  },

  applyMove(state, move, seat): ApplyResult<HokmState> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== this.seatOf(state)) return { ok: false, reason: "not-your-turn" };
    if (state.v !== GAME_STATE_VERSION || !Array.isArray(state.hands) || state.hands.length !== 4) {
      return { ok: false, reason: "invalid-move" };
    }
    const moves = [...state.moves, move];

    /* ── naming trump, which also finishes the deal ─────────────────────── */
    if (state.phase === "choose-trump") {
      if (move.action !== "trump" || move.suit === undefined) return { ok: false, reason: "invalid-move" };
      const { hands, stock } = finishFourDeal(state.hands, state.stock, state.hakem);
      if (hands.some((hand) => hand.length !== 13) || stock.length !== 0) {
        return { ok: false, reason: "invalid-move" };
      }
      return {
        ok: true,
        state: { ...state, phase: "play", trump: move.suit as Suit, hands, stock, turn: state.hakem, ledSuit: null, moves },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── playing to a trick ─────────────────────────────────────────────── */
    if (move.action !== "play" || !move.card || state.trump === null) return { ok: false, reason: "invalid-move" };
    const card: HokmCard = { suit: move.card.suit as Suit, rank: move.card.rank };
    if (!canPlay(state.hands[seat], card, state.ledSuit)) return { ok: false, reason: "invalid-move" };

    const hands = state.hands.map((hand, i) => {
      if (i !== seat) return [...hand];
      const at = hand.findIndex((c) => sameCard(c, card));
      return [...hand.slice(0, at), ...hand.slice(at + 1)];
    });
    const ledSuit = state.ledSuit ?? card.suit;
    const trick = [...state.trick, { seat, card }];

    if (trick.length < 4) {
      return {
        ok: true,
        state: { ...state, hands, trick, ledSuit, turn: nextSeatIn(seat, 4), moves },
        finished: false,
        winnerSeat: null,
      };
    }

    const won = trickWinner(trick, state.trump, ledSuit);
    const team = (won % 2) as 0 | 1;
    const tricks: [number, number] = [...state.tricks] as [number, number];
    tricks[team]++;
    const trickNo = state.trickNo + 1;
    const lastTrick = { winner: won, cards: trick, hand: state.handNo };

    if (tricks[team] < 7) {
      return {
        ok: true,
        state: { ...state, hands, trick: [], ledSuit: null, tricks, trickNo, lastTrick, turn: won, moves },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── the hand is won: score it, and move the hâkem by the rules ─────── */
    // A kot is taking the first seven tricks while the opponents take none —
    // which, at seven tricks played, is exactly "the other side has zero".
    const hakemTeam = (state.hakem % 2) as 0 | 1;
    const swept = tricks[team === 0 ? 1 : 0] === 0;
    const koti = swept && team !== hakemTeam;
    const points = swept ? (koti ? 3 : 2) : 1;
    const score: [number, number] = [...state.score] as [number, number];
    score[team] += points;
    const handLog = [
      ...state.handLog,
      {
        hand: state.handNo,
        winner: team,
        tricks,
        points,
        kot: swept ? (koti ? ("koti" as const) : ("kot" as const)) : ("none" as const),
        hakem: state.hakem,
      },
    ];

    if (score[team] >= 7) {
      return {
        ok: true,
        state: {
          ...state,
          hands,
          trick: [],
          ledSuit: null,
          tricks,
          trickNo,
          lastTrick,
          score,
          handLog,
          turn: won,
          moves,
          result: { winner: won, reason: "game", team, score },
        },
        finished: true,
        winnerSeat: won,
        reason: "game",
      };
    }

    // The hâkem's team held the hand: the hâkem and the dealer both stay.
    // It lost: the hâkem deals next, and the hâkem rank passes to the RIGHT.
    const held = team === hakemTeam;
    const hakem = held ? state.hakem : prevSeatIn(state.hakem, 4);
    const dealer = held ? state.dealer : state.hakem;
    const deal = dealFour(nextSeed(state.seed, state.handNo), hakem);
    return {
      ok: true,
      state: {
        ...state,
        phase: "choose-trump",
        hakem,
        dealer,
        trump: null,
        hands: deal.hands,
        stock: deal.stock,
        trick: [],
        ledSuit: null,
        turn: hakem,
        tricks: [0, 0],
        score,
        handNo: state.handNo + 1,
        trickNo,
        lastTrick,
        handLog,
        moves,
      },
      finished: false,
      winnerSeat: null,
    };
  },
};

/* ══ TWO-PLAYER HOKM ════════════════════════════════════════════════════════ */

export type Hokm2State = StateEnvelope & {
  seed: number;
  phase: "choose-trump" | "discard" | "draw" | "play";
  hakem: Seat;
  dealer: Seat;
  trump: Suit | null;
  /** Two hands, indexed by seat. Private — see `redact`. */
  hands: HokmCard[][];
  /** The undealt stock. Private: only its top card is ever shown, to the drawer. */
  stock: HokmCard[];
  /** How many cards have gone face down. The pile itself is never revealed. */
  discarded: number;
  /** The one card the current drawer is looking at. Theirs alone. */
  offer: HokmCard | null;
  /** What the last draw kept and threw — shown only to the seat that drew. */
  lastReveal: { seat: Seat; kept: HokmCard; thrown: HokmCard | null } | null;
  turn: Seat;
  trick: TrickEntry[];
  ledSuit: Suit | null;
  /** Tricks taken this hand, by SEAT — two players are their own teams. */
  tricks: [number, number];
  score: [number, number];
  handNo: number;
  trickNo: number;
  lastTrick: { winner: Seat; cards: TrickEntry[]; hand: number } | null;
  handLog: HandRecord[];
  moves: Hokm2Move[];
  /** Public counts stamped on by `redact`; see the four-player note. */
  handSizes?: number[];
  stockSize?: number;
};

export const hokm2MoveSchema = z
  .strictObject({
    action: z.enum(["trump", "discard", "take", "pass", "play"]),
    suit: z.number().int().min(0).max(3).optional(),
    cards: z.array(cardSchema).max(3).optional(),
    card: cardSchema.optional(),
  })
  .superRefine((move, ctx) => {
    if (move.action === "trump" && move.suit === undefined) {
      ctx.addIssue({ code: "custom", path: ["suit"], message: "naming trump needs a suit" });
    }
    if (move.action === "discard" && !(move.cards?.length === 2 || move.cards?.length === 3)) {
      ctx.addIssue({ code: "custom", path: ["cards"], message: "the hâkem discards three cards, the opponent two" });
    }
    if (move.action === "play" && move.card === undefined) {
      ctx.addIssue({ code: "custom", path: ["card"], message: "playing needs a card" });
    }
  });
export type Hokm2Move = z.infer<typeof hokm2MoveSchema>;

/** Five cards each; the other forty-two wait in the stock. */
function dealTwo(seed: number, forcedHakem?: Seat): { hakem: Seat; hands: HokmCard[][]; stock: HokmCard[] } {
  const rand = mulberry32(seed);
  const hakem = forcedHakem ?? firstHakem(shuffle(deck52(), rand), 2);
  const cards = shuffle(deck52(), rand);
  return { hakem, hands: [cards.slice(0, 5), cards.slice(5, 10)], stock: cards.slice(10) };
}

export const hokm2: GameEngine<Hokm2State, Hokm2Move> = {
  kind: "hokm2",
  label: "Hokm 2P",
  icon: "🎴",
  moveSchema: hokm2MoveSchema,
  maxStateBytes: 65_536,

  initialState(seed = randomSeed()): Hokm2State {
    const { hakem, hands, stock } = dealTwo(seed);
    return {
      v: GAME_STATE_VERSION,
      result: null,
      seed,
      phase: "choose-trump",
      hakem,
      // In the two-player game the other seat both deals and defends.
      dealer: otherSeat(hakem),
      trump: null,
      hands,
      stock,
      discarded: 0,
      offer: null,
      lastReveal: null,
      turn: hakem,
      trick: [],
      ledSuit: null,
      tricks: [0, 0],
      score: [0, 0],
      handNo: 1,
      trickNo: 0,
      lastTrick: null,
      handLog: [],
      moves: [],
    };
  },

  seatOf(state) {
    return state.result ? null : state.turn;
  },

  /**
   * The two-player game has more private material than hands: the stock, the
   * card currently on offer, what the last draw threw away, and the discard
   * pile (of which only the COUNT is public — "your opponent must not see any
   * of your discarded cards"). The drawer sees one card; the other sees none.
   */
  redact(state, viewer) {
    const hands = state.hands.map((hand, seat) => {
      if (seat !== viewer) return [];
      return state.phase === "choose-trump" && seat !== state.hakem ? [] : hand;
    });
    return {
      ...state,
      hands,
      stock: [],
      offer: state.phase === "draw" && state.turn === viewer ? state.offer : null,
      lastReveal: state.lastReveal?.seat === viewer ? state.lastReveal : null,
      handSizes: state.hands.map((hand) => hand.length),
      stockSize: state.stock.length,
    };
  },

  applyMove(state, move, seat): ApplyResult<Hokm2State> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== this.seatOf(state)) return { ok: false, reason: "not-your-turn" };
    if (state.v !== GAME_STATE_VERSION || !Array.isArray(state.hands) || state.hands.length !== 2) {
      return { ok: false, reason: "invalid-move" };
    }
    const moves = [...state.moves, move];
    const other = otherSeat(seat);

    /* ── naming trump ───────────────────────────────────────────────────── */
    if (state.phase === "choose-trump") {
      if (move.action !== "trump" || move.suit === undefined) return { ok: false, reason: "invalid-move" };
      // The hâkem discards first, then the opponent — the published order.
      return {
        ok: true,
        state: { ...state, phase: "discard", trump: move.suit as Suit, turn: state.hakem, moves },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── the discard: three for the hâkem, two for the opponent ─────────── */
    if (state.phase === "discard") {
      const needed = seat === state.hakem ? 3 : 2;
      if (move.action !== "discard" || !Array.isArray(move.cards) || move.cards.length !== needed) {
        return { ok: false, reason: "invalid-move" };
      }
      const kept = [...state.hands[seat]];
      for (const named of move.cards) {
        const at = kept.findIndex((c) => c.suit === named.suit && c.rank === named.rank);
        if (at < 0) return { ok: false, reason: "invalid-move" };
        kept.splice(at, 1);
      }
      const hands = state.hands.map((hand, i) => (i === seat ? kept : [...hand]));
      const discarded = state.discarded + needed;
      if (seat === state.hakem) {
        return {
          ok: true,
          state: { ...state, hands, discarded, turn: other, moves },
          finished: false,
          winnerSeat: null,
        };
      }
      // Both have thrown: the hâkem starts drawing, looking at one card.
      return {
        ok: true,
        state: {
          ...state,
          phase: "draw",
          hands,
          discarded,
          turn: state.hakem,
          offer: state.stock[0] ?? null,
          moves,
        },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── the draw: keep the card you see, or throw it and take the next ─── */
    if (state.phase === "draw") {
      if (move.action !== "take" && move.action !== "pass") return { ok: false, reason: "invalid-move" };
      if (state.hands[seat].length >= 13 || state.stock.length === 0) return { ok: false, reason: "invalid-move" };
      const stock = [...state.stock];
      const first = stock.shift()!;
      const second = stock.length ? stock.shift()! : null;
      // The last card of the stock cannot be refused — there is nothing behind
      // it to take instead.
      if (move.action === "pass" && second === null) return { ok: false, reason: "invalid-move" };
      const taken = move.action === "take" ? first : second!;
      const thrown = move.action === "take" ? second : first;
      const hands = state.hands.map((hand, i) => (i === seat ? [...hand, taken] : [...hand]));
      const done = stock.length === 0 || hands.every((hand) => hand.length >= 13);
      return {
        ok: true,
        state: {
          ...state,
          phase: done ? "play" : "draw",
          hands,
          stock: done ? [] : stock,
          discarded: state.discarded + (thrown ? 1 : 0),
          offer: done ? null : stock[0] ?? null,
          lastReveal: { seat, kept: taken, thrown },
          // The hâkem leads the first trick, so the play phase opens on them
          // no matter who drew last.
          turn: done ? state.hakem : other,
          trick: [],
          ledSuit: null,
          moves,
        },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── playing to a trick ─────────────────────────────────────────────── */
    if (move.action !== "play" || !move.card || state.trump === null) return { ok: false, reason: "invalid-move" };
    const card: HokmCard = { suit: move.card.suit as Suit, rank: move.card.rank };
    if (!canPlay(state.hands[seat], card, state.ledSuit)) return { ok: false, reason: "invalid-move" };

    const hands = state.hands.map((hand, i) => {
      if (i !== seat) return [...hand];
      const at = hand.findIndex((c) => sameCard(c, card));
      return [...hand.slice(0, at), ...hand.slice(at + 1)];
    });
    const ledSuit = state.ledSuit ?? card.suit;
    const trick = [...state.trick, { seat, card }];

    if (trick.length < 2) {
      return {
        ok: true,
        state: { ...state, hands, trick, ledSuit, turn: other, moves },
        finished: false,
        winnerSeat: null,
      };
    }

    // Two players, so the seat IS the side: 0 or 1 indexes tricks and score.
    const won = trickWinner(trick, state.trump, ledSuit) as 0 | 1;
    const tricks: [number, number] = [...state.tricks] as [number, number];
    tricks[won]++;
    const trickNo = state.trickNo + 1;
    const lastTrick = { winner: won, cards: trick, hand: state.handNo };

    if (tricks[won] < 7) {
      return {
        ok: true,
        state: { ...state, hands, trick: [], ledSuit: null, tricks, trickNo, lastTrick, turn: won, moves },
        finished: false,
        winnerSeat: null,
      };
    }

    /* ── the hand is won ────────────────────────────────────────────────── */
    const swept = tricks[won === 0 ? 1 : 0] === 0;
    const koti = swept && won !== state.hakem;
    const points = swept ? (koti ? 3 : 2) : 1;
    const score: [number, number] = [...state.score] as [number, number];
    score[won] += points;
    const handLog = [
      ...state.handLog,
      {
        hand: state.handNo,
        winner: won,
        tricks,
        points,
        kot: swept ? (koti ? ("koti" as const) : ("kot" as const)) : ("none" as const),
        hakem: state.hakem,
      },
    ];

    if (score[won] >= 7) {
      return {
        ok: true,
        state: {
          ...state,
          hands,
          trick: [],
          ledSuit: null,
          tricks,
          trickNo,
          lastTrick,
          score,
          handLog,
          turn: won,
          moves,
          result: { winner: won, reason: "game", score },
        },
        finished: true,
        winnerSeat: won,
        reason: "game",
      };
    }

    // The hâkem keeps the rank by winning; losing it hands the rank — and the
    // deal — to the other seat.
    const hakem = won === state.hakem ? state.hakem : other;
    const deal = dealTwo(nextSeed(state.seed, state.handNo), hakem);
    return {
      ok: true,
      state: {
        ...state,
        phase: "choose-trump",
        hakem,
        dealer: otherSeat(hakem),
        trump: null,
        hands: deal.hands,
        stock: deal.stock,
        discarded: 0,
        offer: null,
        lastReveal: null,
        trick: [],
        ledSuit: null,
        turn: hakem,
        tricks: [0, 0],
        score,
        handNo: state.handNo + 1,
        trickNo,
        lastTrick,
        handLog,
        moves,
      },
      finished: false,
      winnerSeat: null,
    };
  },
};
