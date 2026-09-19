import { z } from "zod";
import {
  GAME_STATE_VERSION,
  otherSeat,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/* ── THE RULES THIS IMPLEMENTS ───────────────────────────────────────────
 * Hokm (حكم, "command") is Iran's national trick-taking game, and the word is
 * Persian for the trump suit one player commands each hand. Both variants here
 * follow the published rules (pagat.com/whist/hokm.html, which the other
 * write-ups restate):
 *
 *   FOUR PLAYERS ── cards are revealed one at a time around the table. The
 *   first player to receive an Ace is the HÂKEM for the hand; the flip goes
 *   on until ANOTHER player receives an Ace, who becomes the hâkem's partner.
 *   The two teams are that pair against the other two, and they stay FIXED for
 *   the whole match ── only the hâkem rank rotates, never the partnerships.
 *   The dealer is the player to the hâkem's left (the next seat in deal
 *   order, which this project defines as anticlockwise). The hâkem ── who
 *   also receives the first cards of the deal and leads the first trick ──
 *   looks at their first FIVE cards and names the trump suit; only then is
 *   everybody dealt up to thirteen. The hâkem leads, everybody follows suit
 *   when they can, the highest trump takes the trick and otherwise the highest
 *   card of the suit led does. The first team to seven tricks wins the hand
 *   (the hand ends the moment that is certain ── no dead tricks are
 *   played): one point ── or two for a KOT, the hâkem's team taking the
 *   first seven tricks while the opponents take none ── or three for
 *   HÂKEM KOTI, the opponents doing it to the hâkem. First team to seven
 *   points wins the match. If the hâkem's team wins the hand, the hâkem
 *   and the dealer both stay; if it loses, the hâkem becomes the dealer and
 *   the player to the hâkem's RIGHT is the next hâkem.
 *
 *   TWO PLAYERS ── cards are revealed alternately to the two players; the
 *   first Ace is the hâkem and the other seat both deals and defends. The
 *   dealer deals five cards to the hâkem FIRST, then five to the other
 *   player; the remaining forty-two are a face-down stock. The hâkem looks
 *   at their five cards and names trump, then discards three of them face down
 *   (the opponent then discards two) ── the pile is PRIVATE, never shown
 *   to anybody. The two then alternate drawing from the stock: the drawer
 *   looks at the top card WITHOUT the other seeing it and either keeps it (the
 *   next card is looked at and goes face down to the pile) or throws it and
 *   takes the next one, which is compulsory. Twenty-one two-card cycles later
 *   both hold exactly thirteen (the hâkem took eleven of the stock's
 *   forty-two, the opponent ten), the hâkem leads, and the same trick rules
 *   and kot scoring apply ── two points for the hâkem sweeping the first
 *   seven tricks, three against ── first to seven match points wins, and
 *   the hâkem keeps the rank only by winning the hand; losing it hands the
 *   rank and the deal to the other seat.
 *
 * ── PRIVACY, ENFORCED IN `redact` ──────────────────────────────────────────
 * The STORED state holds everything (the server is the source of truth and
 * replays from it), but three of its fields are keys to private cards, and
 * `redact` withholds them from every view:
 *
 *   • `seed` ── the whole match's randomness. A viewer who holds it can
 *     recompute every deal, so before trump is named it would hand the other
 *     players the cards they are not allowed to look at yet. Views carry
 *     `seed: null`; only the server-side snapshot keeps the number.
 *   • the two-player `moves` history ── a discard move names its exact
 *     cards. The rule is that neither player may see the other's discarded
 *     cards, so views carry a discard as a COUNT ("three went face down"),
 *     not the pile. The stored state still holds the cards ── replay needs them.
 *   • the 2p offer / lastReveal are gated to the seat currently deciding.
 *
 * ── TWO DELIBERATE ADAPTATIONS, AND WHY ─────────────────────────────────────────
 * 1. THE FLIPPED CARDS GO BACK. The Ace hunt reads cards off the top; real
 *    players gather them and reshuffle before dealing, and so does this engine
 *    (the flip is a read, not a removal), so every hand is dealt from a full
 *    fifty-two. The one table the rules cannot name a partner in ── all
 *    four Aces landing on a single seat, roughly one deal in 3,800 ── needs
 *    a tie-break: the partner is the seat ACROSS the table (the hâkem + 2),
 *    which is where the traditional seating puts them anyway.
 * 2. THE DRAW IS ONE DECISION, NOT TWO MOVES. In the two-player game the
 *    drawer looks at the top card and gambles on it before seeing the second
 *    one ── the published rules are explicit that keeping the first card
 *    can cost you the better one. The engine keeps that gamble (the offer is
 *    ONE card, and "pass" is irrevocable) and reports what the second card was
 *    in `lastReveal`, so the board can say what you missed without spending a
 *    turn on a choice that was never there.
 *
 * ── RANDOMNESS AND REPLAY ───────────────────────────────────────────────
 * A deal is a shuffle, so it has to come from somewhere. It comes from `seed`,
 * which `initialState()` mints once and STORES in the state: the server keeps
 * the authoritative snapshot, and `moves` folded over that same seed reproduce
 * it byte for byte. The alternative is what this engine used to do ── one
 * fixed shuffle, rotated by the hand number ── which dealt the same first
 * hand to every Hokm game ever created and the same fifty-two cards, shifted
 * by one, to every hand after it. The seed never leaves the process (see the
 * privacy block above); the security boundary is `redact`, which hands each
 * viewer only what the rules let them see.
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
 * The hâkem hunt, two-player form: one card at a time, alternating between the
 * two seats, until an Ace shows. That player is the hâkem; the other seat is
 * the dealer. Unreachable fallback to seat 0 — a deck holds four aces.
 */
function firstHakem(flipped: HokmCard[], seats: number): Seat {
  for (let i = 0; i < flipped.length; i++) if (flipped[i].rank === ACE) return (i % seats) as Seat;
  return 0;
}

/**
 * The hâkem hunt, four-player form: cards are revealed one at a time around
 * the table (deal order is anticlockwise, so the seats are walked in turn
 * order). The first Ace names the HÂKEM. The flip goes on until ANOTHER player
 * takes an Ace — that player is the hâkem's partner, and the two of them are a
 * team against the other two seats for the WHOLE match (partnerships never
 * rotate; only the hâkem rank does).
 *
 * The one case the rules cannot resolve — all four Aces on a single seat,
 * ~1 in 3,800 deals — falls back to the seat across the table, the traditional
 * opposite seat. A deck holds four aces, so the loop always returns.
 */
function huntFour(flipped: HokmCard[], seats: number): { hakem: Seat; partner: Seat } {
  let hakem: Seat | null = null;
  for (let i = 0; i < flipped.length; i++) {
    if (flipped[i].rank !== ACE) continue;
    const seat = (i % seats) as Seat;
    if (hakem === null) hakem = seat;
    else if (seat !== hakem) return { hakem, partner: seat };
  }
  return { hakem: hakem ?? 0, partner: (((hakem ?? 0) + 2) % 4) as Seat };
}

/**
 * Which SIDE a seat plays for. The match's teams are minted once by the
 * partner hunt and stored on the state as `team0` (the first hâkem's team);
 * every later hand — hâkem rank rotated or not — plays the same two teams.
 * States minted before the partner hunt carried no `team0` at all: for them
 * the teams were fixed by seat (0+2 against 1+3), so a missing field falls
 * back to exactly that read rather than breaking an in-flight game.
 */
function teamOf(state: { team0?: [Seat, Seat] } | null | undefined, seat: Seat): 0 | 1 {
  const team = state?.team0;
  if (!team) return (seat % 2) as 0 | 1;
  return team[0] === seat || team[1] === seat ? 0 : 1;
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
  /**
   * The deal seed: the whole match's randomness, in one number. It is the key
   * to every private card in the match, so `redact` publishes it as `null` in
   * every view — the type widens to allow the view, the stored state always
   * keeps a number, and a move that loses it refuses to deal the next hand.
   */
  seed: number | null;
  phase: "choose-trump" | "play";
  hakem: Seat;
  dealer: Seat;
  /**
   * The first hâkem's team for the whole match: the hâkem plus the partner
   * the second Ace named. Absent on states minted before the partner hunt —
   * `teamOf` reads those as the legacy fixed seats (0+2 against 1+3).
   */
  team0?: [Seat, Seat];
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

/**
 * Deal five to each from a fresh shuffle, starting on the hâkem (a round deal:
 * the hâkem takes the first card, then the deal runs around the table).
 *
 * ONE PRNG STREAM PER HAND, TWO READS: the match-opening hand first reads a
 * flip off the top of one shuffle (a read, not a removal — the flipped cards
 * go back, see the adaptation note), which names the hâkem (first Ace) AND
 * the partner (the next Ace on a different seat), and the deal itself comes
 * from the NEXT shuffle of the same stream. A rotated hand passes its hâkem
 * in: no flip happens, the partnership is fixed for the whole match, and the
 * deal opens the stream — exactly as a real table deals, where the hunt is
 * only a prelude to the first hand.
 */
function dealFour(seed: number, forcedHakem?: Seat): {
  hakem: Seat;
  /** Named by the hunt on the opening hand; null on rotated hands. */
  partner: Seat | null;
  hands: HokmCard[][];
  stock: HokmCard[];
} {
  const rand = mulberry32(seed);
  let hakem: Seat;
  let partner: Seat | null = null;
  if (forcedHakem === undefined) {
    ({ hakem, partner } = huntFour(shuffle(deck52(), rand), 4));
  } else {
    hakem = forcedHakem;
  }
  const cards = shuffle(deck52(), rand);
  const hands: HokmCard[][] = [[], [], [], []];
  for (let i = 0; i < 20; i++) hands[(Number(hakem) + i) % 4].push(cards[i]);
  return { hakem, partner, hands, stock: cards.slice(20) };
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
  /**
   * The match's two teams, named once by the partner hunt and stored on the
   * state — NOT seat parity: the second Ace can name an ADJACENT seat as
   * partner, and the whole match then plays {hâkem, partner} against the
   * other two. Legacy states without `team0` fall back to the old parity read.
   */
  sideOf(state, seat) {
    return teamOf(state, seat);
  },

  initialState(seed = randomSeed()): HokmState {
    // The opening hand: the flip names the hâkem AND the partner (whose pair
    // is team0 for the whole match), and the deal starts on the hâkem.
    const { hakem, partner, hands, stock } = dealFour(seed);
    if (partner === null) throw new Error("hokm: the opening hunt must name a partner");
    return {
      v: GAME_STATE_VERSION,
      result: null,
      seed,
      phase: "choose-trump",
      hakem,
      // The dealer is the player to the hâkem's left: the next seat in deal
      // order, this project's established direction for "left".
      dealer: nextSeatIn(hakem, 4),
      team0: [hakem, partner],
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
   * after the suit is named. The SEED is private too — held by a viewer, it
   * recomputes the entire deal, so it would hand those same "face-down" five
   * cards (and the whole 32-card stock order) to the very players the pause is
   * protecting them from. Views carry it as null. Everything else in the
   * state — the trick on the table, the score, whose turn it is — is public.
   */
  redact(state, viewer) {
    const hands = state.hands.map((hand, seat) => {
      if (seat !== viewer) return [];
      return state.phase === "choose-trump" && seat !== state.hakem ? [] : hand;
    });
    return {
      ...state,
      seed: null,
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
    const team = teamOf(state, won);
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
    // "The hâkem's team" is the match's stored team, not a seat-parity guess.
    const hakemTeam = teamOf(state, state.hakem);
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
    // The PARTNERSHIPS stay put either way — team0 is carried through the
    // spread and only the rank moves around the table.
    const held = team === hakemTeam;
    const hakem = held ? state.hakem : prevSeatIn(state.hakem, 4);
    const dealer = held ? state.dealer : state.hakem;
    // A state that lost its seed cannot deal the next hand; that is a corrupt
    // row, and the answer is a refusal, not a crash.
    if (state.seed === null) return { ok: false, reason: "invalid-move" };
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
  /**
   * The deal seed — see the four-player note. It is a key to every private
   * card in the duel (both initial hands, the whole stock order), so views
   * carry it as `null`; the stored state always keeps a number.
   */
  seed: number | null;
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
  /**
   * The match's move history. Stored with FULL fidelity (a discard names its
   * exact cards — replay needs them); in the views `redact` sends out a
   * discard's `cards` is a COUNT instead, because the pile is private to its
   * thrower and the rules let the other player see none of it.
   */
  moves: (Hokm2Move | { action: "discard"; cards: number })[];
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

/**
 * Five to the hâkem, five to the other player, forty-two in the stock.
 *
 * Same stream shape as the four-player deal: the opening hand reads its flip
 * (alternating between the two seats; first Ace is the hâkem, the other seat
 * both deals and defends) off the top of one shuffle, then deals from the NEXT
 * shuffle. The deal starts on the HÂKEM — they "receive the first cards" —
 * so when the hâkem is not seat 0 the first five go to seat 1, not to seat 0.
 */
function dealTwo(seed: number, forcedHakem?: Seat): { hakem: Seat; hands: HokmCard[][]; stock: HokmCard[] } {
  const rand = mulberry32(seed);
  const hakem = forcedHakem ?? firstHakem(shuffle(deck52(), rand), 2);
  const cards = shuffle(deck52(), rand);
  const firstFive = cards.slice(0, 5);
  const secondFive = cards.slice(5, 10);
  return {
    hakem,
    hands: hakem === 0 ? [firstFive, secondFive] : [secondFive, firstFive],
    stock: cards.slice(10),
  };
}

export const hokm2: GameEngine<Hokm2State, Hokm2Move> = {
  kind: "hokm2",
  label: "Hokm 2P",
  icon: "🎴",
  moveSchema: hokm2MoveSchema,
  maxStateBytes: 65_536,

  initialState(seed = randomSeed()): Hokm2State {
    // First Ace is the hâkem; the deal starts on them, so the first five cards
    // are the hâkem's whatever seat they hold.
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
   * card currently on offer, what the last draw threw away, the DISCARD PILE
   * (a discard move names its exact cards in the stored history; a view must
   * carry only the COUNT — neither player may see the other's discarded
   * cards), and the seed (a key to both initial hands and the whole stock
   * order). The drawer sees one card; the other sees none.
   */
  redact(state, viewer) {
    const hands = state.hands.map((hand, seat) => {
      if (seat !== viewer) return [];
      return state.phase === "choose-trump" && seat !== state.hakem ? [] : hand;
    });
    return {
      ...state,
      seed: null,
      hands,
      stock: [],
      offer: state.phase === "draw" && state.turn === viewer ? state.offer : null,
      lastReveal: state.lastReveal?.seat === viewer ? state.lastReveal : null,
      moves: state.moves.map((move) =>
        move.action === "discard" && move.cards !== undefined
          ? { action: "discard" as const, cards: Array.isArray(move.cards) ? move.cards.length : move.cards }
          : move
      ),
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
    // deal — to the other seat. There are no partners to preserve in the duel.
    const hakem = won === state.hakem ? state.hakem : other;
    // A state that lost its seed cannot deal the next hand; that is a corrupt
    // row, and the answer is a refusal, not a crash.
    if (state.seed === null) return { ok: false, reason: "invalid-move" };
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
