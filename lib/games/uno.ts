import { z } from "zod";
import {
  GAME_STATE_VERSION,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/* ── THE RULES THIS IMPLEMENTS ───────────────────────────────────────────────
 * UNO, the shedding game everyone already knows how to play. Both variants
 * here follow the published rules (mattel's official sheet, which every
 * write-up restates):
 *
 *   THE DECK ── 108 cards. For each of the four colours: one 0, two each of
 *   1-9, and two each of Skip, Reverse and Draw Two (25 per colour, 100). Plus
 *   four Wild and four Wild Draw Four. Seven cards each, and the top of the
 *   rest is turned over to start the discard pile. A Wild Draw Four as that
 *   starter is not a starter at all: it goes back and the next card is turned.
 *
 *   A TURN ── play a card that matches the top of the pile by COLOUR or by
 *   NUMBER/SYMBOL, or play a Wild. No match means you draw one. The card you
 *   draw is the only card you may then play, and if it does not fit you keep it
 *   and the turn passes. Skip takes the next player's turn; Reverse turns the
 *   order around (and with two players it acts as a Skip, so the player goes
 *   again — the published two-player rule); Draw Two makes the next player draw
 *   two and lose their turn; Wild lets you name the colour; Wild Draw Four does
 *   both, and may only be played when you hold NO card of the colour in play.
 *
 *   THE ROUND ── the first player to shed every card wins the round and scores
 *   the cards still held by everybody else: face value for numbers, 20 for
 *   Skip/Reverse/Draw Two, 50 for either Wild. A card played as the round's
 *   last still does its work, so going out on a Draw Two pays for the two cards
 *   it forces.
 *
 * ── FIVE DELIBERATE DECISIONS, AND WHY ────────────────────────────────────────
 * 1. A ROUND IS THE MATCH. The published game is a race to 500 points over
 *    however many rounds it takes — which, in a chat, is a game that outlives
 *    the conversation. MatChat plays ONE round per session and puts the scoring
 *    where it still means something: the result carries every player's
 *    remaining card points, so a four-player table has a full ranking without
 *    asking anyone for another twenty minutes. A rematch is a new round with
 *    the seats rotated, which is exactly what "play again" means.
 * 2. NO STACKING. Four Draw Twos on top of each other is a house rule, not the
 *    published game. A Draw Two is drawn by the next player and the turn moves
 *    on, always.
 * 3. THE WILD DRAW FOUR IS JUDGED, NOT CHALLENGED. At a real table you play it
 *    and hope nobody asks to see your hand; the challenge is a social
 *    mechanism, and a server has a better one. The engine simply refuses a +4
 *    while you hold a card of the colour in play, and says so.
 * 4. DRAWING IS NOT A FREE ACTION. You may draw only when you cannot play —
 *    the published rule — so "draw until you can" is not a strategy here, and
 *    the board can grey the button out honestly.
 * 5. THE UNO CALL IS AUTOMATIC. Everyone can see how many cards a player
 *    holds, and the server announces the last one the moment it happens. There
 *    is no penalty window, because a window is a timer and this app has no
 *    timers (the No-Polling Rule, docs/GAMES.md) — and because "you forgot to
 *    say it" is the least interesting way to lose a game of cards.
 *
 * ── PRIVACY, ENFORCED IN `redact` ───────────────────────────────────────────
 * The STORED state holds the whole table: every hand, the draw pile in order,
 * the card the current player just drew. `redact` publishes less:
 *
 *   • every hand but the viewer's arrives as an empty array, with `handSizes`
 *     carrying the public count (how many cards each player holds is table
 *     information, and it is what the UNO call is made of);
 *   • the draw pile arrives as `drawCount` — its ORDER is a key to every card
 *     still to come, so the array itself never leaves the process;
 *   • `seed` arrives as null: it recomputes the whole deal, so a viewer holding
 *     it would know every hand before the first move;
 *   • `drawn` is the drawer's alone — the one card of theirs that is face up to
 *     them and to nobody else.
 * The discard pile is deliberately NOT redacted: every card in it was played in
 * the open, so it is the table's shared history rather than anybody's hand.
 *
 * ── RANDOMNESS AND REPLAY ───────────────────────────────────────────────────
 * A shuffle has to come from somewhere, so it comes from `seed`: minted once by
 * `initialState()` and STORED in the state, with every later shuffle — the deal
 * itself, and each reshuffle of the discard back into the draw pile — derived
 * from that one number and the `reshuffles` counter. Nothing is ever re-rolled,
 * so `initialState(seed)` folded over `moves` reproduces a table byte for byte,
 * which is what makes the server's snapshot the authority and the tests below
 * possible. A state that has lost its seed refuses to reshuffle rather than
 * inventing cards.
 */

/* ── Cards ───────────────────────────────────────────────────────────────── */

export const UNO_COLORS = ["Red", "Yellow", "Green", "Blue"] as const;
export type UnoColor = 0 | 1 | 2 | 3;
/** The fifth "colour": a Wild, which is played against any pile. */
export const UNO_WILD_COLOR = 4;

export const UNO_SKIP = 10;
export const UNO_REVERSE = 11;
export const UNO_DRAW_TWO = 12;
export const UNO_WILD = 13;
export const UNO_WILD_DRAW_FOUR = 14;

/** Cards dealt to each player. */
export const UNO_HAND_SIZE = 7;

/**
 * One card. `color` is 0-3, or 4 for a Wild; `value` is 0-9 for a number, and
 * 10-14 for the symbols above. Two plain numbers rather than a union of shapes
 * because the state is jsonb and the board paints a hundred of these.
 */
export type UnoCard = { color: UnoColor | typeof UNO_WILD_COLOR; value: number };

const COLOR_INDEXES = [0, 1, 2, 3] as const;

/** The 108-card deck, in canonical order. Shuffled by whoever deals it. */
export function unoDeck(): UnoCard[] {
  const cards: UnoCard[] = [];
  for (const color of COLOR_INDEXES) {
    cards.push({ color, value: 0 });
    for (let value = 1; value <= 9; value++) {
      cards.push({ color, value }, { color, value });
    }
    for (const value of [UNO_SKIP, UNO_REVERSE, UNO_DRAW_TWO]) {
      cards.push({ color, value }, { color, value });
    }
  }
  for (let i = 0; i < 4; i++) {
    cards.push({ color: UNO_WILD_COLOR, value: UNO_WILD });
    cards.push({ color: UNO_WILD_COLOR, value: UNO_WILD_DRAW_FOUR });
  }
  return cards;
}

/** What a card is worth when somebody else goes out: numbers face, actions 20, Wilds 50. */
export function unoPoints(card: UnoCard): number {
  if (card.value <= 9) return card.value;
  return card.value <= UNO_DRAW_TWO ? 20 : 50;
}

/** A card's name, for aria labels and the board's sentences ("Red 7"). */
export function unoCardName(card: UnoCard): string {
  if (card.color === UNO_WILD_COLOR) {
    return card.value === UNO_WILD_DRAW_FOUR ? "Wild Draw Four" : "Wild";
  }
  const color = UNO_COLORS[card.color];
  if (card.value <= 9) return `${color} ${card.value}`;
  if (card.value === UNO_SKIP) return `${color} Skip`;
  if (card.value === UNO_REVERSE) return `${color} Reverse`;
  if (card.value === UNO_DRAW_TWO) return `${color} Draw Two`;
  return `${color} card`;
}

/** What a card shows, in one or two characters — the face of the small cards. */
export function unoCardGlyph(card: UnoCard): string {
  if (card.value <= 9) return String(card.value);
  if (card.value === UNO_SKIP) return "⊘";
  if (card.value === UNO_REVERSE) return "⇄";
  if (card.value === UNO_DRAW_TWO) return "+2";
  if (card.value === UNO_WILD) return "W";
  return "+4";
}

export function unoHandPoints(hand: UnoCard[]): number {
  return hand.reduce((sum, card) => sum + unoPoints(card), 0);
}

function sameCard(a: UnoCard, b: UnoCard): boolean {
  return a.color === b.color && a.value === b.value;
}

/** Is this jsonb-shaped value a card? Exported for the client's own reader. */
export function isUnoCard(value: unknown): value is UnoCard {
  if (!value || typeof value !== "object") return false;
  const { color, value: v } = value as { color?: unknown; value?: unknown };
  return (
    typeof color === "number" && color >= 0 && color <= UNO_WILD_COLOR &&
    typeof v === "number" && v >= 0 && v <= UNO_WILD_DRAW_FOUR
  );
}

/**
 * Does this card fit the pile, ignoring what is in anybody's hand?
 *
 * Exported because the board has to paint exactly the decision the server will
 * make: a card that is dimmed here and accepted there (or the reverse) is the
 * board telling a player something untrue. Colour, then number/symbol — and a
 * Wild always fits. A Wild on TOP matches nothing by number: `+4` is not "a 4".
 */
export function unoPlayable(card: UnoCard, top: UnoCard, color: UnoColor | null): boolean {
  if (card.color === UNO_WILD_COLOR) return true;
  if (color !== null && card.color === color) return true;
  if (card.color === top.color) return true;
  return card.value <= UNO_DRAW_TWO && card.value === top.value;
}

/**
 * May this card be played from THIS hand right now? `unoPlayable` plus the one
 * rule that needs the rest of the hand — the Wild Draw Four's demand that you
 * hold no card of the colour in play.
 */
export function unoMayPlay(
  hand: UnoCard[],
  card: UnoCard,
  top: UnoCard,
  color: UnoColor | null
): boolean {
  if (!unoPlayable(card, top, color)) return false;
  if (card.color !== UNO_WILD_COLOR || card.value !== UNO_WILD_DRAW_FOUR) return true;
  return !hand.some((held) => held.color === color);
}

/* ── Randomness: one seed, every shuffle derived from it ──────────────────── */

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

/** Fisher-Yates, in place, from the engine's own stream. */
function shuffle(cards: UnoCard[], rand: () => number): UnoCard[] {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

/** A seed for a fresh table. The server mints it; the state keeps it. */
function randomSeed(): number {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0] >>> 0;
}

/** The next shuffle's seed: derived from the table's, never re-rolled. */
function mixSeed(seed: number, round: number): number {
  return (seed ^ Math.imul(round + 1, 0x9e3779b9)) >>> 0;
}

/* ── State ───────────────────────────────────────────────────────────────── */

/**
 * What the last move did, in PUBLIC terms. Stored so the board can say one
 * sentence about it ("Theo drew two") without re-deriving the rule that caused
 * it — and safe to publish, because every branch of it is something everyone
 * at the table watched happen.
 */
export type UnoEvent =
  | { kind: "play"; seat: Seat; card: UnoCard }
  | { kind: "skip"; seat: Seat; card: UnoCard; victim: Seat }
  | { kind: "reverse"; seat: Seat; card: UnoCard; dir: 1 | -1 }
  | { kind: "draw"; seat: Seat; victim: Seat; n: number }
  | { kind: "drew"; seat: Seat; n: number };

/**
 * The round's own result: a winner (null = draw) and what every hand was worth
 * when the cards stopped. The points are the reason a one-round game still has
 * a full ranking — and they are typed here so the board, the card and the
 * harness read numbers rather than `unknown`.
 */
export type UnoResult = { winner: Seat | null; reason: string; points: number[] };

export type UnoState = StateEnvelope & {
  /** Narrowed from the envelope's open payload: a round always scores. */
  result: UnoResult | null;
  /**
   * The table's randomness in one number: the deal and every reshuffle. It is a
   * key to every hand and to the whole draw pile, so `redact` sends it as null.
   */
  seed: number | null;
  /** How many times the discard has been shuffled back in — the seed's counter. */
  reshuffles: number;
  /** One hand per seat. Private — see `redact`. */
  hands: UnoCard[][];
  /** The face-down pile, in order. Private — the count is public. */
  draw: UnoCard[];
  /** Everything played, oldest first; the last entry is the pile's top. Public. */
  discard: UnoCard[];
  /** The colour in play — the top card's, or the one a Wild named. */
  color: UnoColor | null;
  /** +1 clockwise through the seats, -1 the other way. Reversed by Reverse. */
  dir: 1 | -1;
  turn: Seat;
  /** "color" only while an opening Wild waits for the first player's call. */
  phase: "play" | "color";
  /** The card the current player drew: the only one they may play, or pass. */
  drawn: UnoCard | null;
  lastEvent: UnoEvent | null;
  moves: UnoMove[];
  /** Public counts stamped on by `redact`; the rules never read them. */
  handSizes?: number[];
  drawCount?: number;
};

export const unoMoveSchema = z
  .strictObject({
    action: z.enum(["play", "draw", "pass", "color"]),
    card: z
      .object({
        color: z.number().int().min(0).max(UNO_WILD_COLOR),
        value: z.number().int().min(0).max(UNO_WILD_DRAW_FOUR),
      })
      .optional(),
    color: z.number().int().min(0).max(3).optional(),
  })
  .superRefine((move, ctx) => {
    const wild = move.card?.color === UNO_WILD_COLOR;
    if (move.action === "play" && move.card === undefined) {
      ctx.addIssue({ code: "custom", path: ["card"], message: "playing needs a card" });
    }
    if (move.action === "play" && move.card && wild && move.color === undefined) {
      ctx.addIssue({ code: "custom", path: ["color"], message: "a Wild names the colour it wants" });
    }
    if (move.action === "play" && move.card && !wild && move.color !== undefined) {
      ctx.addIssue({ code: "custom", path: ["color"], message: "only a Wild chooses a colour" });
    }
    if (move.action === "color" && move.color === undefined) {
      ctx.addIssue({ code: "custom", path: ["color"], message: "naming a colour needs one" });
    }
    if ((move.action === "draw" || move.action === "pass") && (move.card || move.color !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["action"], message: "drawing and passing carry nothing" });
    }
  });
export type UnoMove = z.infer<typeof unoMoveSchema>;

/* ── The deal ────────────────────────────────────────────────────────────── */

type Deal = { hands: UnoCard[][]; draw: UnoCard[]; discard: UnoCard[]; color: UnoColor | null; phase: "play" | "color"; dir: 1 | -1; turn: Seat; starter: UnoEvent | null };

/**
 * Deal seven to each seat and turn the starter.
 *
 * Seats are dealt to in order (seat 0 first, the way a dealer deals), and the
 * starter is the first card of what is left. A Wild Draw Four cannot start a
 * round — the published rule — so it is rotated to the bottom of the pile and
 * the next card is turned; the flip is bounded because only four such cards
 * exist in 108 and a handless deck cannot be made of them.
 *
 * The starter's own effect is applied here rather than left to the first move,
 * because it decides WHOSE move that is: a Skip skips seat 0, a Reverse sends
 * play the other way (with two seats it is the two-player rule — the non-dealer
 * simply starts), a Draw Two makes seat 0 draw and lose the turn, and a Wild
 * leaves the colour open for seat 0 to call.
 */
function dealUno(seed: number, seats: 2 | 4): Deal {
  const rand = mulberry32(seed);
  const deck = shuffle(unoDeck(), rand);
  const hands: UnoCard[][] = Array.from({ length: seats }, () => []);
  for (let i = 0; i < UNO_HAND_SIZE * seats; i++) hands[i % seats].push(deck.shift()!);

  let starter = deck.shift()!;
  for (let flip = 0; flip < 8 && starter.color === UNO_WILD_COLOR && starter.value === UNO_WILD_DRAW_FOUR; flip++) {
    deck.push(starter);
    starter = deck.shift()!;
  }

  const base: Deal = {
    hands,
    draw: deck,
    discard: [starter],
    color: starter.color === UNO_WILD_COLOR ? null : (starter.color as UnoColor),
    phase: "play",
    dir: 1,
    turn: 0,
    starter: null,
  };

  if (starter.color === UNO_WILD_COLOR) {
    // A Wild opens the colour question before anybody has played: the first
    // player names it, and that call is their move.
    return starter.value === UNO_WILD
      ? { ...base, phase: "color" }
      : base;
  }
  if (starter.value === UNO_SKIP || starter.value === UNO_DRAW_TWO) {
    // The first player loses the turn either way; a Draw Two also costs them
    // two cards, which is why the starter is applied instead of ignored.
    const drawn: UnoCard[] = [];
    if (starter.value === UNO_DRAW_TWO) {
      for (let i = 0; i < 2 && base.draw.length; i++) drawn.push(base.draw.shift()!);
    }
    base.hands[0] = [...base.hands[0], ...drawn];
    return {
      ...base,
      turn: 1,
      starter:
        starter.value === UNO_DRAW_TWO
          ? { kind: "draw", seat: 0, victim: 0, n: drawn.length }
          : { kind: "skip", seat: 0, card: starter, victim: 0 },
    };
  }
  if (starter.value === UNO_REVERSE) {
    // In the duel a Reverse is a Skip (the published two-player reading), so
    // seat 0 loses the dealt turn and the direction — which two seats cannot
    // reverse — stays put. Around a four-seat table play really does run the
    // other way: the LAST seat opens, and the deal runs backwards from there.
    return base.hands.length === 2
      ? { ...base, turn: 1, starter: { kind: "skip", seat: 0, card: starter, victim: 0 } }
      : { ...base, dir: -1, turn: 3, starter: { kind: "reverse", seat: 0, card: starter, dir: -1 } };
  }
  return base;
}

/* ── The engine, twice ───────────────────────────────────────────────────── */

type Pull =
  | { ok: true; cards: UnoCard[]; draw: UnoCard[]; discard: UnoCard[]; reshuffles: number }
  | { ok: false; reason: "empty" | "seed" };

function readable(state: UnoState): boolean {
  return (
    state.v === GAME_STATE_VERSION &&
    Array.isArray(state.hands) &&
    (state.hands.length === 2 || state.hands.length === 4) &&
    state.hands.every((hand) => Array.isArray(hand) && hand.every(isUnoCard)) &&
    Array.isArray(state.draw) &&
    state.draw.every(isUnoCard) &&
    Array.isArray(state.discard) &&
    state.discard.length > 0 &&
    state.discard.every(isUnoCard) &&
    (state.dir === 1 || state.dir === -1) &&
    (state.phase === "play" || state.phase === "color") &&
    typeof state.turn === "number" &&
    state.turn >= 0 &&
    state.turn < state.hands.length
  );
}

/** Who plays `n` turns after `from`, in the current direction. */
function advance(state: UnoState, from: Seat, n: number, dir: 1 | -1 = state.dir): Seat {
  const count = state.hands.length;
  return ((((from + dir * n) % count) + count) % count) as Seat;
}

/**
 * Take `n` cards off the top, reshuffling the discard back in when the pile
 * runs dry. The reshuffle keeps the top card where it is (it is the pile's
 * face, and the card the next player must match) and shuffles the rest from a
 * seed derived from the table's own plus the reshuffle count — so a long game
 * is still a deterministic function of its moves.
 *
 * "empty" means the table genuinely has nothing left to give; "seed" means the
 * row lost the number that would let it shuffle honestly. They are different
 * answers: the first ends the round, the second refuses the move.
 */
function pull(state: UnoState, n: number): Pull {
  let draw = [...state.draw];
  let discard = [...state.discard];
  let reshuffles = state.reshuffles;
  const cards: UnoCard[] = [];
  while (cards.length < n) {
    if (draw.length === 0) {
      if (discard.length <= 1) return { ok: false, reason: "empty" };
      if (state.seed === null) return { ok: false, reason: "seed" };
      reshuffles += 1;
      const top = discard[discard.length - 1];
      draw = shuffle(discard.slice(0, -1), mulberry32(mixSeed(state.seed, reshuffles)));
      discard = [top];
    }
    cards.push(draw.shift()!);
  }
  return { ok: true, cards, draw, discard, reshuffles };
}

/** The result envelope for a round that ended: winner (null = draw) + scoring. */
function finish(state: UnoState, hands: UnoCard[][], winner: Seat | null, reason: string): ApplyResult<UnoState> {
  return {
    ok: true,
    state: {
      ...state,
      hands,
      result: { winner, reason, points: hands.map((hand) => unoHandPoints(hand)) },
    },
    finished: true,
    winnerSeat: winner,
    reason,
  };
}

/**
 * One rules module, one factory: the four-player table and the duel differ in
 * how many seats the deal fills and in the published two-player reading of
 * Reverse (it acts as a Skip). Everything else — the deck, the matching, the
 * effects, the scoring, the redaction — is the same code, so the two kinds
 * cannot drift apart the way two copied engines would.
 */
function makeUno(kind: "uno" | "uno2", label: string, icon: string, seats: 2 | 4): GameEngine<UnoState, UnoMove> {
  return {
    kind,
    label,
    icon,
    moveSchema: unoMoveSchema,
    /** A long round with every move recorded: ~30 KB, ceiling 64. */
    maxStateBytes: 65_536,
    /** Four seats at the classic table; the duel leaves it implicit. */
    ...(seats === 4 ? { seats: 4 } : {}),

    initialState(seed = randomSeed()): UnoState {
      const deal = dealUno(seed, seats);
      return {
        v: GAME_STATE_VERSION,
        result: null,
        seed,
        reshuffles: 0,
        hands: deal.hands,
        draw: deal.draw,
        discard: deal.discard,
        color: deal.color,
        dir: deal.dir,
        turn: deal.turn,
        phase: deal.phase,
        drawn: null,
        lastEvent: deal.starter,
        moves: [],
      };
    },

    seatOf(state) {
      return state.result ? null : state.turn;
    },

    /**
     * Hands, the draw pile's order, the seed and the card just drawn are the
     * table's secrets; everything else — the discard, whose turn it is, how many
     * cards each player holds, which way play runs — is on the table.
     */
    redact(state, viewer) {
      return {
        ...state,
        seed: null,
        hands: state.hands.map((hand, seat) => (seat === viewer ? hand : [])),
        draw: [],
        drawCount: state.draw.length,
        handSizes: state.hands.map((hand) => hand.length),
        drawn: state.drawn !== null && state.turn === viewer ? state.drawn : null,
      };
    },

    applyMove(state, move, seat): ApplyResult<UnoState> {
      if (state.result) return { ok: false, reason: "game-over" };
      if (seat !== this.seatOf(state)) return { ok: false, reason: "not-your-turn" };
      if (!readable(state)) return { ok: false, reason: "invalid-move" };
      const moves = [...state.moves, move];
      const top = state.discard[state.discard.length - 1];

      /* ── the opening Wild: naming the colour IS the first move ─────────── */
      if (state.phase === "color") {
        if (move.action !== "color" || move.color === undefined) return { ok: false, reason: "invalid-move" };
        return {
          ok: true,
          state: { ...state, phase: "play", color: move.color as UnoColor, moves },
          finished: false,
          winnerSeat: null,
        };
      }

      /* ── drawing: legal only when nothing in hand fits ─────────────────── */
      if (move.action === "draw") {
        if (state.drawn !== null) return { ok: false, reason: "invalid-move" };
        const hand = state.hands[seat];
        if (hand.some((card) => unoMayPlay(hand, card, top, state.color))) {
          return { ok: false, reason: "invalid-move" };
        }
        const pulled = pull(state, 1);
        if (!pulled.ok) {
          if (pulled.reason === "seed") return { ok: false, reason: "invalid-move" };
          // Nothing left anywhere and nobody can play: the round is over by
          // points rather than by a hand shed — the one exit a table of stuck
          // players can take.
          const points = state.hands.map((cards) => unoHandPoints(cards));
          const best = Math.min(...points);
          const winners = points.filter((p) => p === best).length;
          return finish(
            { ...state, moves },
            state.hands,
            winners === 1 ? (points.indexOf(best) as Seat) : null,
            "exhausted"
          );
        }
        const card = pulled.cards[0];
        const hands = state.hands.map((cards, i) => (i === seat ? [...cards, card] : cards));
        const playable = unoMayPlay(hands[seat], card, top, state.color);
        return {
          ok: true,
          state: {
            ...state,
            hands,
            draw: pulled.draw,
            discard: pulled.discard,
            reshuffles: pulled.reshuffles,
            // A card that fits stays in the drawer's hand and waits for them to
            // play it or pass; one that does not ends the turn on the spot.
            drawn: playable ? card : null,
            turn: playable ? seat : advance(state, seat, 1),
            lastEvent: { kind: "drew", seat, n: 1 },
            moves,
          },
          finished: false,
          winnerSeat: null,
        };
      }

      /* ── passing: only after a draw, and only over the drawn card ───────── */
      if (move.action === "pass") {
        if (state.drawn === null) return { ok: false, reason: "invalid-move" };
        return {
          ok: true,
          state: { ...state, drawn: null, turn: advance(state, seat, 1), moves },
          finished: false,
          winnerSeat: null,
        };
      }

      /* ── playing a card ────────────────────────────────────────────────── */
      if (move.action !== "play" || !move.card || !isUnoCard(move.card)) return { ok: false, reason: "invalid-move" };
      const card = move.card as UnoCard;
      const hand = state.hands[seat];
      const at = hand.findIndex((held) => sameCard(held, card));
      if (at < 0) return { ok: false, reason: "invalid-move" };
      // After drawing, the drawn card is the only card on offer — the published
      // rule, and the reason `drawn` is stored rather than merely painted.
      if (state.drawn !== null && !sameCard(card, state.drawn)) return { ok: false, reason: "invalid-move" };
      if (!unoMayPlay(hand, card, top, state.color)) return { ok: false, reason: "invalid-move" };
      if (card.color === UNO_WILD_COLOR && move.color === undefined) return { ok: false, reason: "invalid-move" };

      const hands = state.hands.map((cards, i) => (i === seat ? cards.filter((_, k) => k !== at) : cards));
      const color: UnoColor | null = card.color === UNO_WILD_COLOR ? (move.color as UnoColor) : (card.color as UnoColor);
      const drained = card.value === UNO_DRAW_TWO ? 2 : card.value === UNO_WILD_DRAW_FOUR ? 4 : 0;
      let dir = state.dir;
      let turn: Seat;
      let lastEvent: UnoEvent;

      if (card.color === UNO_WILD_COLOR) {
        if (card.value === UNO_WILD_DRAW_FOUR) {
          const victim = advance(state, seat, 1);
          turn = advance(state, seat, 2);
          lastEvent = { kind: "draw", seat, victim, n: 4 };
        } else {
          turn = advance(state, seat, 1);
          lastEvent = { kind: "play", seat, card };
        }
      } else if (card.value === UNO_SKIP) {
        const victim = advance(state, seat, 1);
        turn = advance(state, seat, 2);
        lastEvent = { kind: "skip", seat, card, victim };
      } else if (card.value === UNO_REVERSE) {
        if (state.hands.length === 2) {
          // The published two-player reading: with two seats a Reverse is a
          // Skip, so the player who played it goes again instead of "reversing"
          // a turn order that has only one direction.
          turn = seat;
          lastEvent = { kind: "skip", seat, card, victim: advance(state, seat, 1) };
        } else {
          dir = (dir === 1 ? -1 : 1) as 1 | -1;
          turn = advance({ ...state, dir }, seat, 1);
          lastEvent = { kind: "reverse", seat, card, dir };
        }
      } else if (card.value === UNO_DRAW_TWO) {
        const victim = advance(state, seat, 1);
        turn = advance(state, seat, 2);
        lastEvent = { kind: "draw", seat, victim, n: 2 };
      } else {
        turn = advance(state, seat, 1);
        lastEvent = { kind: "play", seat, card };
      }

      /**
       * A forced draw happens even when the card that caused it emptied a hand:
       * the cards are drawn before the round is scored, because at a real table
       * they land on the table before anybody counts. If the pile has nothing
       * left to give, the effect simply has nothing to do.
       */
      let nextHands = hands;
      let draw = state.draw;
      let discard = state.discard;
      let reshuffles = state.reshuffles;
      if (drained > 0) {
        const victim = advance(state, seat, 1);
        const pulled = pull({ ...state, hands }, drained);
        if (pulled.ok) {
          nextHands = nextHands.map((cards, i) => (i === victim ? [...cards, ...pulled.cards] : cards));
          draw = pulled.draw;
          discard = pulled.discard;
          reshuffles = pulled.reshuffles;
        }
      }

      const base: UnoState = {
        ...state,
        hands: nextHands,
        draw,
        discard: [...discard, card],
        reshuffles,
        color,
        dir,
        turn,
        drawn: null,
        lastEvent,
        moves,
      };

      // The round is over the moment a hand is empty — the forced draws above
      // are already in the pile and therefore in the score.
      if (nextHands[seat].length === 0) return finish(base, nextHands, seat, "hand");
      return { ok: true, state: base, finished: false, winnerSeat: null };
    },
  };
}

/**
 * The classic table: four players, each for themselves, play passing to the
 * next seat (or the previous one, after a Reverse).
 */
export const uno = makeUno("uno", "UNO", "🌈", 4);

/**
 * The duel: two seats, seven cards each, and the published two-player reading
 * of Reverse. A challenge from a direct chat names one opponent, which is why
 * this variant exists at all — a four-seat table is anchored to the group chat
 * its challenge provisions (docs/GAMES.md).
 */
export const uno2 = makeUno("uno2", "UNO 2P", "🟥", 2);
