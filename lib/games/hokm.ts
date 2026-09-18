import { z } from "zod";
import { GAME_STATE_VERSION, type ApplyResult, type GameEngine, type Seat, type StateEnvelope } from "./types";

/** Hokm (also called Court Piece): four players, two fixed partnerships.
 * Seats 0 and 2 play together; seats 1 and 3 play together. The hakem is seat 0.
 * A hand is 13 tricks. The side taking seven tricks wins the hand; a clean sweep
 * scores two points, otherwise one. First partnership to seven points wins.
 * This engine deliberately keeps the complete position in the server snapshot so
 * reconnects and the four-player realtime view are deterministic.
 */
export type HokmCard = { suit: 0 | 1 | 2 | 3; rank: number };
export type HokmState = StateEnvelope & {
  phase: "choose-trump" | "play";
  hakem: Seat;
  dealer: Seat;
  trump: 0 | 1 | 2 | 3 | null;
  hands: HokmCard[][];
  /** Remaining cards dealt after the hakem names trump (eight each). */
  stock: HokmCard[];
  trick: { seat: Seat; card: HokmCard }[];
  ledSuit: 0 | 1 | 2 | 3 | null;
  turn: Seat;
  tricks: [number, number];
  score: [number, number];
  history: { winner: Seat; cards: { seat: Seat; card: HokmCard }[] }[];
};

export const hokmMoveSchema = z.strictObject({
  action: z.enum(["trump", "play"]),
  suit: z.number().int().min(0).max(3).optional(),
  card: z.object({ suit: z.number().int().min(0).max(3), rank: z.number().int().min(2).max(14) }).optional(),
});
export type HokmMove = z.infer<typeof hokmMoveSchema>;

const suits = [0, 1, 2, 3] as const;
function deck(): HokmCard[] {
  const cards: HokmCard[] = [];
  for (const suit of suits) for (let rank = 2; rank <= 14; rank++) cards.push({ suit, rank });
  // A fixed legal opening position makes server and client replayable. Dealing
  // is not a security boundary; the server remains authoritative on every move.
  for (let i = cards.length - 1; i > 0; i--) { const j = (i * 17 + 11) % (i + 1); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}
function next(seat: Seat): Seat { return ((seat + 1) % 4) as Seat; }
function team(seat: Seat): 0 | 1 { return (seat % 2) as 0 | 1; }
function sameCard(a: HokmCard, b: HokmCard) { return a.suit === b.suit && a.rank === b.rank; }
function deal(seed: number): { hands: HokmCard[][]; stock: HokmCard[] } {
  const cards = deck();
  for (let i = 0; i < seed % cards.length; i++) cards.push(cards.shift()!);
  const hands: HokmCard[][] = [[], [], [], []];
  cards.slice(0, 20).forEach((card, i) => hands[i % 4].push(card));
  return { hands, stock: cards.slice(20) };
}
function canPlay(hand: HokmCard[], card: HokmCard, led: number | null): boolean {
  if (!hand.some((c) => sameCard(c, card))) return false;
  return led === null || card.suit === led || !hand.some((c) => c.suit === led);
}
function winner(trick: { seat: Seat; card: HokmCard }[], trump: number, led: number): Seat {
  return trick.reduce((best, entry) => {
    const b = best.card, c = entry.card;
    const cTrump = c.suit === trump, bTrump = b.suit === trump;
    if (cTrump !== bTrump) return cTrump ? entry : best;
    if (!cTrump && c.suit !== led) return best;
    if (!bTrump && b.suit !== led) return entry;
    return c.rank > b.rank ? entry : best;
  }).seat;
}

export const hokm: GameEngine<HokmState, HokmMove> = {
  kind: "hokm", label: "Hokm", icon: "🃏", moveSchema: hokmMoveSchema, maxStateBytes: 32_768,
  initialState(): HokmState {
    const { hands, stock } = deal(0);
    return { v: GAME_STATE_VERSION, result: null, phase: "choose-trump", hakem: 0, dealer: 3, trump: null, hands, stock, trick: [], ledSuit: null, turn: 0, tricks: [0, 0], score: [0, 0], history: [] };
  },
  seatOf(state) { return state.result ? null : state.phase === "choose-trump" ? state.hakem : state.turn; },
  applyMove(state, move, seat): ApplyResult<HokmState> {
    if (state.result || seat !== this.seatOf(state)) return { ok: false, reason: state.result ? "game-over" : "not-your-turn" };
    if (state.v !== GAME_STATE_VERSION || !Array.isArray(state.hands) || state.hands.length !== 4) return { ok: false, reason: "invalid-move" };
    if (state.phase === "choose-trump") {
      if (move.action !== "trump" || move.suit === undefined) return { ok: false, reason: "invalid-move" };
      const hands = state.hands.map((h) => [...h]);
      state.stock.forEach((card, i) => hands[i % 4].push(card));
      return { ok: true, state: { ...state, phase: "play", trump: move.suit as 0|1|2|3, hands, stock: [], turn: state.hakem, ledSuit: null }, finished: false, winnerSeat: null };
    }
    if (move.action !== "play" || !move.card || state.trump === null || !canPlay(state.hands[seat], move.card as HokmCard, state.ledSuit)) return { ok: false, reason: "invalid-move" };
    const hands = state.hands.map((h, i) => i === seat ? h.filter((c) => !sameCard(c, move.card as HokmCard)) : [...h]);
    const trick = [...state.trick, { seat, card: { suit: move.card.suit as 0|1|2|3, rank: move.card.rank } }];
    const ledSuit = state.ledSuit ?? move.card.suit as 0|1|2|3;
    if (trick.length < 4) return { ok: true, state: { ...state, hands, trick, ledSuit, turn: next(seat) }, finished: false, winnerSeat: null };
    const won = winner(trick, state.trump, ledSuit), t = team(won);
    const tricks: [number, number] = [...state.tricks] as [number, number]; tricks[t]++;
    const history = [...state.history, { winner: won, cards: trick }];
    if (tricks[t] >= 7) {
      const sweep = tricks[t] === 13;
      const score: [number, number] = [...state.score] as [number, number]; score[t] += sweep ? 2 : 1;
      const finished = score[t] >= 7;
      const result = finished ? { winner: won as Seat, reason: "game", team: t, score } : null;
      if (finished) return { ok: true, state: { ...state, hands, trick: [], ledSuit: null, tricks, score, history, turn: won, phase: "play", result }, finished: true, winnerSeat: won, reason: "game" };
      const nextHakem = next(state.hakem), nextDeal = deal(history.length);
      return { ok: true, state: { ...state, phase: "choose-trump", hakem: nextHakem, dealer: next(state.dealer), trump: null, hands: nextDeal.hands, stock: nextDeal.stock, trick: [], ledSuit: null, turn: nextHakem, tricks: [0, 0], score, history }, finished: false, winnerSeat: null };
    }
    return { ok: true, state: { ...state, hands, trick: [], ledSuit: null, tricks, history, turn: won }, finished: false, winnerSeat: null };
  },
};
