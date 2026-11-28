"use client";
import { useRef, useState } from "react";
import { toastBad, toastInfo } from "@/lib/ui-toast";
import { useQueryClient } from "@tanstack/react-query";
import { userLabel } from "@/lib/chat-format";
import { ApiError } from "@/lib/chat-queries";
import { CHESS_SQUARES } from "@/lib/games/chess";
import type { ChessMove, ChessState } from "@/lib/games/chess";
import { CONNECT4_CELLS } from "@/lib/games/connect4";
import type { EightBallMove } from "@/lib/games/eightball";
import type { HandRecord, Hokm2Move, HokmCard, HokmMove } from "@/lib/games/hokm";
import { isUnoCard, type UnoCard, type UnoEvent, type UnoMove } from "@/lib/games/uno";
import {
  BACKGAMMON_POINTS,
  type BackgammonEvent,
  type BackgammonMove,
} from "@/lib/games/backgammon";
import { mapFor } from "@/lib/games/estates/maps";
import { GAME_STATE_VERSION, type Seat } from "@/lib/games/types";
import {
  gameKeys,
  useGameMove,
  useGameRematch,
  useGameResign,
  useGameRespond,
  type GameSummary,
  type GameView,
} from "@/lib/games/client";

/**
 * The seat-relative vocabulary every game surface speaks — the chat card, the
 * hub's board sheet, and any future surface. One copy, because "You won" and
 * "{name} won" are the SAME fact seen from two seats, and two components
 * translating it independently is how one of them eventually says the wrong
 * thing about who won.
 *
 * Nothing here decides anything: verdicts come from the server's view
 * (winnerSeat, status), names from the server's player rows, legality from the
 * engine. These functions only TRANSLATE server state into sentences and
 * forward taps into mutations.
 *
 * ── THE STATE READERS ───────────────────────────────────────────────────────
 * `tttFromState` / `c4FromState` are the client's copy of each engine's state
 * SHAPE (the pollRef precedent: the wire is the contract, not a shared module).
 * They are deliberately permissive — a malformed envelope returns null and the
 * surface draws no board rather than crashing — and they never recompute a
 * verdict; they only lift the fields the board needs to paint.
 */

/** The client-side read of a tic-tac-toe envelope. Malformed → null → no board. */
export function tttFromState(
  state: Record<string, unknown>
): { board: number[]; line: number[] | null; reason: string | null } | null {
  const raw = state.board;
  if (!Array.isArray(raw) || raw.length !== 9) return null;
  const board = raw.map((v) => (typeof v === "number" && v >= 0 && v <= 2 ? Math.trunc(v) : 0));
  const result = state.result as { line?: unknown; reason?: unknown } | null | undefined;
  let line: number[] | null = null;
  if (result && Array.isArray(result.line)) {
    const nums = result.line.filter((n): n is number => typeof n === "number" && n >= 0 && n <= 8);
    if (nums.length === 3) line = nums;
  }
  return { board, line, reason: result && typeof result.reason === "string" ? result.reason : null };
}

/** The client-side read of a Connect 4 envelope (42 cells). Malformed → null. */
export function c4FromState(
  state: Record<string, unknown>
): { board: number[]; line: number[] | null; reason: string | null } | null {
  const raw = state.board;
  if (!Array.isArray(raw) || raw.length !== CONNECT4_CELLS) return null;
  const board = raw.map((v) => (typeof v === "number" && v >= 0 && v <= 2 ? Math.trunc(v) : 0));
  const result = state.result as { line?: unknown; reason?: unknown } | null | undefined;
  let line: number[] | null = null;
  if (result && Array.isArray(result.line)) {
    const nums = result.line.filter(
      (n): n is number => typeof n === "number" && n >= 0 && n < CONNECT4_CELLS
    );
    if (nums.length >= 4) line = nums;
  }
  return { board, line, reason: result && typeof result.reason === "string" ? result.reason : null };
}

/** Client-side read of an 8-ball envelope. Malformed → null → no board. */
export interface EBBall { id: number; x: number; y: number; p: 0 | 1 }
export interface EBShot { a: number; pw: number; sx?: number; sy?: number; cx?: number; cy?: number; pk: number[]; foul?: string }
export interface EBView {
  turn: number;
  balls: EBBall[];
  groups: null | { solids: number; stripes: number };
  isBreak: boolean;
  ballInHand: boolean;
  /**
   * Which part of the table a ball-in-hand placement covers: "kitchen" (behind
   * the head string, after a foul ON THE BREAK) or "table" (anywhere, after a
   * foul during play). Anything else — including every state written before
   * the rule existed — reads as the table, so an in-flight old game keeps
   * playing instead of refusing a placement it does not understand.
   */
  bih: "table" | "kitchen";
  lastFoul: string | null;
  shots: EBShot[];
  result: { winner: number | null; reason: string } | null;
}

export function ebFromState(state: Record<string, unknown>): EBView | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== 1) return null;
  const balls = (state as { balls?: unknown }).balls;
  const shots = (state as { shots?: unknown }).shots;
  if (!Array.isArray(balls) || balls.length !== 16) return null;
  if (!Array.isArray(shots)) return null;
  const valid = balls.every(
    (b) =>
      !!b && typeof b === "object" &&
      typeof (b as EBBall).id === "number" &&
      typeof (b as EBBall).x === "number" &&
      typeof (b as EBBall).y === "number" &&
      ((b as EBBall).p === 0 || (b as EBBall).p === 1)
  );
  if (!valid) return null;
  const groups = (state as { groups?: unknown }).groups;
  return {
    turn: typeof (state as { turn?: unknown }).turn === "number" ? (state as { turn: number }).turn : 0,
    balls: balls as EBBall[],
    groups: groups && typeof groups === "object" ? (groups as EBView["groups"]) : null,
    isBreak: !!(state as { isBreak?: unknown }).isBreak,
    ballInHand: !!(state as { ballInHand?: unknown }).ballInHand,
    bih: (state as { bih?: unknown }).bih === "kitchen" ? "kitchen" : "table",
    lastFoul: typeof (state as { lastFoul?: unknown }).lastFoul === "string"
      ? (state as { lastFoul: string }).lastFoul
      : null,
    shots: shots as EBShot[],
    result: (state as { result?: EBView["result"] }).result ?? null,
  };
}

/**
 * The client-side read of a chess envelope (64 squares). Malformed → null → no
 * board. Permissive by design, like the other readers: it checks the SHAPE the
 * engine needs and hands the object over untouched, because the engine's own
 * guard (which `chessLegalMoves` runs) is the authority on whether a position
 * is readable — two validators here would only be a chance to disagree.
 */
export function chessFromState(state: Record<string, unknown>): ChessState | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const board = (state as { board?: unknown }).board;
  if (!Array.isArray(board) || board.length !== CHESS_SQUARES) return null;
  if (!board.every((p) => typeof p === "number" && Number.isInteger(p) && p >= 0 && p <= 12)) return null;
  const turn = (state as { turn?: unknown }).turn;
  if (turn !== 0 && turn !== 1) return null;
  const castling = (state as { castling?: unknown }).castling;
  if (typeof castling !== "number" || castling < 0 || castling > 15) return null;
  const ep = (state as { ep?: unknown }).ep;
  if (ep !== null && (typeof ep !== "number" || ep < 0 || ep > 63)) return null;
  const halfmove = (state as { halfmove?: unknown }).halfmove;
  if (typeof halfmove !== "number" || halfmove < 0) return null;
  const moves = (state as { moves?: unknown }).moves;
  const san = (state as { san?: unknown }).san;
  if (!Array.isArray(moves) || !Array.isArray(san)) return null;
  const result = (state as { result?: unknown }).result as ChessState["result"] | undefined;
  return {
    v: GAME_STATE_VERSION,
    board: board as number[],
    turn: turn as Seat,
    castling,
    ep: ep as number | null,
    halfmove,
    moves: moves.filter((m): m is string => typeof m === "string"),
    san: san.filter((m): m is string => typeof m === "string"),
    keys: [],
    result: result ?? null,
  };
}

/**
 * The client-side read of a Hokm envelope — one reader for BOTH variants, which
 * differ only in how many hands there are (four for the partnership game, two
 * for the duel) and in which phases exist. Malformed → null → no board, the
 * same contract as every other reader here.
 *
 * What it reads is the REDACTED state: every hand but the viewer's arrives as
 * an empty array, the stock arrives empty, and the card on offer arrives only
 * for the seat drawing it. That is not malformation — it is the engine's
 * `redact` doing its job — so "empty" is a value this reader passes through,
 * while `handSizes` (public table information) says how many cards are really
 * behind each empty array.
 */
export interface HokmView {
  seats: 2 | 4;
  phase: "choose-trump" | "discard" | "draw" | "play";
  hakem: number;
  dealer: number;
  /**
   * The four-player match's two teams, as the server minted them (the first
   * hâkem plus the partner the second Ace named). Null in the duel — there
   * are no teams — and null on four-player states minted before the partner
   * hunt existed, where seats are fixed 0+2 against 1+3.
   */
  team0: [number, number] | null;
  trump: number | null;
  hands: HokmCard[][];
  handSizes: number[];
  stockSize: number;
  discarded: number;
  offer: HokmCard | null;
  lastReveal: { seat: number; kept: HokmCard; thrown: HokmCard | null } | null;
  trick: { seat: number; card: HokmCard }[];
  ledSuit: number | null;
  tricks: [number, number];
  score: [number, number];
  handNo: number;
  trickNo: number;
  lastTrick: { winner: number; cards: { seat: number; card: HokmCard }[]; hand: number } | null;
  handLog: HandRecord[];
  result: { winner: number | null; reason?: string; team?: number } | null;
}

const HOKM_PHASES = ["choose-trump", "discard", "draw", "play"] as const;

function isCard(value: unknown): value is HokmCard {
  if (!value || typeof value !== "object") return false;
  const { suit, rank } = value as { suit?: unknown; rank?: unknown };
  return typeof suit === "number" && suit >= 0 && suit <= 3 && typeof rank === "number" && rank >= 2 && rank <= 14;
}

export function hokmFromState(state: Record<string, unknown>): HokmView | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const hands = (state as { hands?: unknown }).hands;
  if (!Array.isArray(hands) || (hands.length !== 2 && hands.length !== 4)) return null;
  if (!hands.every((hand) => Array.isArray(hand) && hand.every(isCard))) return null;
  const phase = (state as { phase?: unknown }).phase;
  if (!HOKM_PHASES.includes(phase as (typeof HOKM_PHASES)[number])) return null;
  const num = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
  const pair = (value: unknown): [number, number] =>
    Array.isArray(value) && value.length === 2 ? [num(value[0], 0), num(value[1], 0)] : [0, 0];
  const trick = (state as { trick?: unknown }).trick;
  const entries = Array.isArray(trick) ? trick : [];
  const reveal = (state as { lastReveal?: unknown }).lastReveal as HokmView["lastReveal"] | null | undefined;
  // The match's teams, when the server minted them: two numbers, in any order
  // (the board only ever asks "is this seat on team0"). Anything else — the
  // duel, or a pre-hunt state — is null, which the board reads as the legacy
  // fixed seats.
  const team0Raw = (state as { team0?: unknown }).team0;
  const team0 =
    Array.isArray(team0Raw) && team0Raw.length === 2 && team0Raw.every((n) => typeof n === "number")
      ? ([team0Raw[0], team0Raw[1]] as [number, number])
      : null;
  return {
    seats: hands.length as 2 | 4,
    phase: phase as HokmView["phase"],
    hakem: num((state as { hakem?: unknown }).hakem, 0),
    dealer: num((state as { dealer?: unknown }).dealer, 0),
    team0,
    trump: typeof (state as { trump?: unknown }).trump === "number" ? ((state as { trump: number }).trump) : null,
    hands: hands as HokmCard[][],
    handSizes: Array.isArray((state as { handSizes?: unknown }).handSizes)
      ? ((state as { handSizes: number[] }).handSizes)
      : (hands as HokmCard[][]).map((hand) => hand.length),
    stockSize: num((state as { stockSize?: unknown }).stockSize, 0),
    discarded: num((state as { discarded?: unknown }).discarded, 0),
    offer: isCard((state as { offer?: unknown }).offer) ? ((state as { offer: HokmCard }).offer) : null,
    lastReveal: reveal && isCard(reveal.kept) ? reveal : null,
    trick: entries
      .filter((entry) => !!entry && typeof entry === "object" && isCard((entry as { card?: unknown }).card))
      .map((entry) => ({ seat: num((entry as { seat?: unknown }).seat, 0), card: (entry as { card: HokmCard }).card })),
    ledSuit: typeof (state as { ledSuit?: unknown }).ledSuit === "number" ? ((state as { ledSuit: number }).ledSuit) : null,
    tricks: pair((state as { tricks?: unknown }).tricks),
    score: pair((state as { score?: unknown }).score),
    handNo: num((state as { handNo?: unknown }).handNo, 1),
    trickNo: num((state as { trickNo?: unknown }).trickNo, 0),
    lastTrick: (() => {
      const last = (state as { lastTrick?: unknown }).lastTrick as HokmView["lastTrick"] | null | undefined;
      return last && Array.isArray(last.cards) ? last : null;
    })(),
    handLog: Array.isArray((state as { handLog?: unknown }).handLog)
      ? ((state as { handLog: HandRecord[] }).handLog)
      : [],
    result: (state as { result?: HokmView["result"] }).result ?? null,
  };
}

/**
 * The client-side read of a UNO envelope — one reader for BOTH variants, which
 * differ only in how many hands there are (four at the classic table, two in
 * the duel). Malformed → null → no board, the same contract as every other
 * reader here.
 *
 * What it reads is the REDACTED state: every hand but the viewer's arrives as
 * an empty array, the draw pile arrives as a count, and the card the viewer
 * just drew arrives only to the viewer. That is not malformation — it is the
 * engine's `redact` doing its job — so `handSizes` (public table information,
 * and what an UNO call is made of) is what says how many cards are really
 * behind each empty array.
 *
 * `top` is lifted out of the discard because it is the card every decision is
 * made against; the pile behind it is history the board draws as a stack.
 */
export interface UnoView {
  seats: 2 | 4;
  hands: UnoCard[][];
  handSizes: number[];
  drawCount: number;
  discard: UnoCard[];
  top: UnoCard;
  /** The colour in play; null only while an opening Wild waits to be called. */
  color: number | null;
  dir: 1 | -1;
  turn: number;
  phase: "play" | "color";
  drawn: UnoCard | null;
  lastEvent: UnoEvent | null;
  result: { winner: number | null; reason?: string; points?: number[] } | null;
}

/* ── Estates: the city board's client read ───────────────────────────────── */

/** One seat's public row, as every viewer sees it (nothing private exists). */
export interface EstatesPlayerView {
  position: number;
  cash: number;
  inJail: boolean;
  jailAttempts: number;
  jailFreeCards: number;
  eliminated: boolean;
}
export interface EstatesDeedView {
  owner: number | null;
  houses: number;
  mortgaged: boolean;
}
export interface EstatesTradeView {
  by: number;
  to: number;
  giveMoney: number;
  giveSpaces: number[];
  giveKeys: number;
  takeMoney: number;
  takeSpaces: number[];
  takeKeys: number;
}
export type EstatesPhaseView =
  | { t: "decide" }
  | { t: "offer"; space: number; extra: boolean }
  | { t: "auction"; space: number; bidders: number[]; cursor: number; topBid: number; topBidder: number | null; extra: boolean }
  | { t: "debt"; amount: number; creditor: number | null; resume: "decide" | "end" }
  | { t: "trade"; offer: EstatesTradeView }
  | { t: "end" };

export interface EstatesLogView {
  n: number;
  kind: string;
  seat: number;
  other?: number | null;
  amount?: number;
  space?: number;
  dice?: number[];
  card?: string;
  deck?: string;
}

export interface EstatesView {
  seats: number;
  turn: number;
  doubles: number;
  /** Casts thrown at this table so far — the board's per-cast animation key. */
  rolls: number;
  /** Turns handed on since the opening — the round counter of the round limit. */
  turns: number;
  phase: EstatesPhaseView;
  players: EstatesPlayerView[];
  deeds: (EstatesDeedView | null)[];
  pot: number;
  lastRoll: number[] | null;
  log: EstatesLogView[];
  mapName: string;
  /** Raw, validated-at-creation map space objects; the board reads names/prices/groups from these. */
  spaces: Record<string, unknown>[];
  decks: { id: string; name: string }[];
  /** Cards remaining per deck — the pile SIZES the redaction leaves countable. */
  deckRemaining: Record<string, number>;
  /** card id → its map-printed face text, for the log's reading. */
  cardTexts: Record<string, string>;
  /** Map-declared face art: group id → public asset path (the deed postcard). */
  art: Record<string, string>;
  /** Map-declared tile glyphs: group id → the one picture a tile face shows. */
  glyphs: Record<string, string>;
  salary: number;
  rules: {
    auctions: boolean;
    evenBuild: boolean;
    jailFine: number;
    jailTurns: number;
    freeParkingJackpot: boolean;
    endOnFirstBankruptcy: boolean;
    /** Full rounds before the gavel falls on the richest purse; 0 = play it out. */
    roundLimit: number;
    teams: "none" | "duos";
  };
  result: {
    winner: number | null;
    reason: string;
    order?: number[];
    wealth?: number[];
    fell?: number[];
  } | null;
}

const ESTATES_PHASES = new Set(["decide", "offer", "auction", "debt", "trade", "end"]);

/**
 * The client read of an Estates envelope. Permissive at the leaves (a future
 * log kind the reader doesn't know still renders) but strict at the trunk:
 * no seats count, no spaces array, no phase → no board, exactly like every
 * reader above. Legality is NEVER derived here — the board imports the shared
 * engine's own hint function for that, the unoMayPlay precedent.
 */
export function estatesFromState(state: Record<string, unknown>): EstatesView | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const seats = (state as { seats?: unknown }).seats;
  const players = (state as { players?: unknown }).players;
  const deeds = (state as { deeds?: unknown }).deeds;
  // The state carries the map's NAME, not its tiles — 21 KB of deeds is the
  // whole row, and the registry module that owns the tiles is shared code a
  // client can import like any engine (the unoMayPlay precedent, again).
  const mapId = (state as { map?: unknown }).map;
  const map = typeof mapId === "string" ? mapFor(mapId) : null;
  const spaces = map?.spaces;
  const rulesRaw = (state as { rules?: unknown }).rules as Record<string, unknown> | undefined;
  const phaseRaw = (state as { phase?: unknown }).phase as { t?: unknown } | undefined;
  if (typeof seats !== "number" || !Array.isArray(players) || players.length !== seats) return null;
  if (!Array.isArray(deeds) || !Array.isArray(spaces) || !rulesRaw || !phaseRaw) return null;
  if (typeof phaseRaw.t !== "string" || !ESTATES_PHASES.has(phaseRaw.t)) return null;
  if (deeds.length !== spaces.length) return null;

  const num = (v: unknown, fb: number) => (typeof v === "number" ? v : fb);
  const bool = (v: unknown) => v === true;
  const decks = (state as { decks?: unknown }).decks as Record<string, { order?: unknown; reshuffles?: unknown }> | undefined;
  const mapDecks = Array.isArray(map?.decks) ? (map!.decks as { id: string; name: string }[]) : [];
  const deckRemaining: Record<string, number> = {};
  for (const deck of mapDecks) {
    const pile = decks?.[deck.id];
    deckRemaining[deck.id] = pile && Array.isArray(pile.order) ? pile.order.length : 0;
  }
  const cardTexts: Record<string, string> = {};
  for (const deck of mapDecks) {
    for (const card of (deck as { cards?: { id: string; text: string }[] }).cards ?? []) {
      cardTexts[card.id] = card.text;
    }
  }
  const art = (map?.art as Record<string, string> | undefined) ?? {};
  const glyphs = (map?.glyphs as Record<string, string> | undefined) ?? {};

  const logRaw = (state as { log?: unknown }).log;
  const resultRaw = (state as { result?: unknown }).result as Record<string, unknown> | null;

  return {
    seats,
    turn: num((state as { turn?: unknown }).turn, 0),
    doubles: num((state as { doubles?: unknown }).doubles, 0),
    rolls: num((state as { rolls?: unknown }).rolls, 0),
    turns: num((state as { turns?: unknown }).turns, 0),
    phase: phaseRaw as EstatesPhaseView,
    players: players as EstatesPlayerView[],
    deeds: deeds as (EstatesDeedView | null)[],
    pot: num((state as { pot?: unknown }).pot, 0),
    lastRoll: Array.isArray((state as { lastRoll?: unknown }).lastRoll) ? ((state as { lastRoll?: unknown }).lastRoll as number[]) : null,
    log: Array.isArray(logRaw) ? (logRaw as EstatesLogView[]) : [],
    mapName: typeof map?.name === "string" ? map.name : "Estates",
    spaces: spaces as Record<string, unknown>[],
    decks: mapDecks,
    deckRemaining,
    cardTexts,
    art,
    glyphs,
    salary: typeof (map?.economy as { salary?: unknown } | undefined)?.salary === "number" ? (map!.economy as { salary: number }).salary : 0,
    rules: {
      auctions: rulesRaw.auctions !== false,
      evenBuild: rulesRaw.evenBuild !== false,
      jailFine: num(rulesRaw.jailFine, 0),
      jailTurns: num(rulesRaw.jailTurns, 3),
      freeParkingJackpot: bool(rulesRaw.freeParkingJackpot),
      endOnFirstBankruptcy: bool(rulesRaw.endOnFirstBankruptcy),
      roundLimit: num(rulesRaw.roundLimit, 0),
      teams: rulesRaw.teams === "duos" ? "duos" : "none",
    },
    result: resultRaw
      ? {
          winner: typeof resultRaw.winner === "number" ? resultRaw.winner : null,
          reason: typeof resultRaw.reason === "string" ? (resultRaw.reason as string) : "",
          order: Array.isArray(resultRaw.order) ? (resultRaw.order as number[]) : undefined,
          wealth: Array.isArray(resultRaw.wealth) ? (resultRaw.wealth as number[]) : undefined,
          fell: Array.isArray(resultRaw.fell) ? (resultRaw.fell as number[]) : undefined,
        }
      : null,
  };
}

export function unoFromState(state: Record<string, unknown>): UnoView | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const hands = (state as { hands?: unknown }).hands;
  if (!Array.isArray(hands) || (hands.length !== 2 && hands.length !== 4)) return null;
  if (!hands.every((hand) => Array.isArray(hand) && hand.every(isUnoCard))) return null;
  const discard = (state as { discard?: unknown }).discard;
  if (!Array.isArray(discard) || discard.length === 0 || !discard.every(isUnoCard)) return null;
  const phase = (state as { phase?: unknown }).phase;
  if (phase !== "play" && phase !== "color") return null;
  const num = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
  const top = discard[discard.length - 1] as UnoCard;
  const color = (state as { color?: unknown }).color;
  const sizes = (state as { handSizes?: unknown }).handSizes;
  return {
    seats: hands.length as 2 | 4,
    hands: hands as UnoCard[][],
    handSizes: Array.isArray(sizes) ? (sizes as number[]) : (hands as UnoCard[][]).map((h) => h.length),
    drawCount: num((state as { drawCount?: unknown }).drawCount, 0),
    discard: discard as UnoCard[],
    top,
    color:
      typeof color === "number" && color >= 0 && color <= 3
        ? color
        : top.color === 4
          ? null
          : top.color,
    dir: (state as { dir?: unknown }).dir === -1 ? -1 : 1,
    turn: num((state as { turn?: unknown }).turn, 0),
    phase,
    drawn: isUnoCard((state as { drawn?: unknown }).drawn) ? ((state as { drawn: UnoCard }).drawn) : null,
    lastEvent:
      (state as { lastEvent?: unknown }).lastEvent && typeof (state as { lastEvent: unknown }).lastEvent === "object"
        ? ((state as { lastEvent: UnoEvent }).lastEvent)
        : null,
    result: (state as { result?: UnoView["result"] }).result ?? null,
  };
}

/**
 * The client-side read of a backgammon envelope. Malformed → null → no board,
 * the same contract as every other reader here.
 *
 * Backgammon hides nothing but the future: the points, both bars, both
 * bear-off counts, the dice on the table and the last event are all public, so
 * this reader is closer to chess's than to UNO's. What it DOES do is hand the
 * board the two facts it cannot derive from an array of signed counts without
 * re-implementing geometry: how many checkers each seat has on the bar, and
 * how many it has borne off (the win condition is one of those reaching
 * fifteen, and the board should be able to say so without an engine call).
 */
export interface BackgammonView {
  /** Twenty-four signed counts: positive is seat 0's, negative is seat 1's. */
  points: number[];
  bar: [number, number];
  off: [number, number];
  /** The dice still to be played this turn — four of them after a double. */
  dice: number[];
  turn: number;
  /** Consecutive passes: the run that ends in the deadlock draw. */
  passed: number;
  lastEvent: BackgammonEvent | null;
  result: { winner: number | null; reason?: string; points?: number[] } | null;
}

export function backgammonFromState(state: Record<string, unknown>): BackgammonView | null {
  if (!state || typeof state !== "object") return null;
  if ((state as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const points = (state as { points?: unknown }).points;
  if (!Array.isArray(points) || points.length !== BACKGAMMON_POINTS) return null;
  if (!points.every((count) => typeof count === "number" && Number.isInteger(count))) return null;
  const bar = (state as { bar?: unknown }).bar;
  const off = (state as { off?: unknown }).off;
  if (!Array.isArray(bar) || bar.length !== 2 || !bar.every((count) => typeof count === "number")) return null;
  if (!Array.isArray(off) || off.length !== 2 || !off.every((count) => typeof count === "number")) return null;
  const dice = (state as { dice?: unknown }).dice;
  if (!Array.isArray(dice) || !dice.every((die) => typeof die === "number" && die >= 1 && die <= 6)) return null;
  const turn = (state as { turn?: unknown }).turn;
  if (turn !== 0 && turn !== 1) return null;
  return {
    points: points as number[],
    bar: bar as [number, number],
    off: off as [number, number],
    dice: dice as number[],
    turn,
    passed: typeof (state as { passed?: unknown }).passed === "number" ? ((state as { passed: number }).passed) : 0,
    lastEvent:
      (state as { lastEvent?: unknown }).lastEvent && typeof (state as { lastEvent: unknown }).lastEvent === "object"
        ? ((state as { lastEvent: BackgammonEvent }).lastEvent)
        : null,
    result: (state as { result?: BackgammonView["result"] }).result ?? null,
  };
}

/**
 * The envelope's own word for how the game ended ("line", "full", "resign").
 *
 * Read from `state.result` — part of EVERY state's envelope, whatever the kind
 * — rather than from one kind's parsed state: resign is INFRASTRUCTURE (the
 * queries layer writes it without asking an engine), so a status line that only
 * understood tic-tac-toe would call a resigned Connect 4 game a plain win.
 */
export function resultReason(view: GameView): string | null {
  const result = view.state?.result as { reason?: unknown } | null | undefined;
  return result && typeof result.reason === "string" ? result.reason : null;
}

/** A seat's player, named the way the rest of the app names people. */
export function playerName(view: GameView, seat: number | null): string {
  if (seat === null) return "The other player";
  const player = view.players.find((p) => p.seat === seat);
  if (!player) return "The other player";
  return userLabel({
    name: player.name,
    displayName: player.displayName,
    username: player.username,
  });
}

/**
 * The one other player in a DUEL. This is deliberately not "the opponent of a
 * game": a four-seat table has three, and picking seat 0 or 1 to represent them
 * was a bug — the card called the wrong person the opponent, and told you it
 * was their turn when the seat on turn was somebody else entirely.
 *
 *   named by the turn   → `playerName(view, view.turnSeat)`
 *   named as the winner → `playerName(view, view.winnerSeat)`
 *   the whole table     → `versusLine(view)`
 */
export function opponentName(view: GameView): string {
  const me = view.yourSeat;
  return playerName(view, me === null ? null : me === 0 ? 1 : 0);
}

/** Everybody but the viewer, lowest seat first — the order play moves in. */
export function otherPlayers(view: GameView) {
  return view.players
    .filter((player) => player.seat !== view.yourSeat)
    .sort((a, b) => a.seat - b.seat);
}

/** True when this session has more than one other player. */
export function isParty(view: GameView): boolean {
  return otherPlayers(view).length > 1;
}

/**
 * "vs Mira" at two seats, "vs Mira +2" at four — the one line a surface needs
 * to say who this game is against without pretending there is only one of
 * them. A party table names the player whose turn it is when it can: the row
 * is read while waiting, and the person you are waiting FOR is the useful name.
 */
export function versusLine(view: GameView): string {
  const others = otherPlayers(view);
  if (others.length === 0) return "";
  if (others.length === 1) return `vs ${playerName(view, others[0]!.seat)}`;
  const onTurn = others.find((player) => player.seat === view.turnSeat) ?? others[0]!;
  return `vs ${playerName(view, onTurn.seat)} +${others.length - 1}`;
}

/**
 * A summary's representative opponent, named — the ONE other player a hub row
 * can name at all (a summary carries one of them; `playerCount` says how many
 * there really are). "Unknown" is a deleted account, not an absent one.
 */
export function summaryOpponentName(summary: SummaryNames): string {
  return summary.opponent
    ? userLabel({
        name: summary.opponent.name,
        displayName: summary.opponent.displayName,
        username: summary.opponent.username,
      })
    : "Unknown";
}

/** The subsets of a summary these three helpers read. */
type SummaryNames = {
  opponent: { seat: number; name: string | null; displayName: string | null; username: string } | null;
  playerCount: number;
  yourSeat: number;
  turnSeat: number | null;
};

/** "vs Mira" at two seats, "vs Mira +2" at four — for a row with no state. */
export function summaryVersus(summary: SummaryNames): string {
  const more = Math.max(0, summary.playerCount - 2);
  return more > 0 ? `vs ${summaryOpponentName(summary)} +${more}` : `vs ${summaryOpponentName(summary)}`;
}

/** Who the summary is waiting on, when the row's one opponent IS that player. */
export function summaryTurnName(summary: SummaryNames): string | null {
  if (summary.turnSeat === null) return null;
  if (summary.turnSeat === summary.yourSeat) return "you";
  if (summary.opponent && summary.opponent.seat === summary.turnSeat) {
    return summaryOpponentName(summary);
  }
  return null;
}

/**
 * The turn BADGE — the one-line, uppercase, in-board answer to "is it me?".
 *
 * Every board used to phrase this itself, and they disagreed: backgammon said
 * "Your turn / Sara", Estates said "Your turn / Sara's turn", and the shelf
 * under Estates printed its own status twice (`myTurn ? status : status`). At a
 * glance you could not tell whether a given pill was telling you it was your
 * move or somebody else's, because half of them name the player and half name
 * the state. This is the single sentence every board now prints.
 *
 *   your move        → "Your turn"
 *   somebody else's  → "Mira's turn"   (never a bare name: a bare name is a label)
 *   between turns    → "Waiting…"
 *   table finished   → "Game over"
 */
export function turnBadge(
  view: { status: string; turnSeat: number | null; yourSeat: number | null },
  nameOf: (seat: number) => string
): string {
  if (view.status === "finished" || view.status === "abandoned") return "Game over";
  if (view.status === "invited") return "Not started";
  if (view.status !== "active") return "Not started";
  if (view.yourSeat !== null && view.turnSeat === view.yourSeat) return "Your turn";
  if (view.turnSeat === null) return "Waiting…";
  return `${nameOf(view.turnSeat)}'s turn`;
}

/** The one status sentence for a full view: whose turn, who won, what died. */
export function statusLine(view: GameView): string {
  const me = view.yourSeat;
  const other = opponentName(view);
  switch (view.status) {
    case "invited":
      if (view.createdBySeat !== me) return `${playerName(view, view.createdBySeat)} invited you`;
      // A party invite goes to several people in ONE group card, and the game
      // opens when the first of them answers — so "waiting for Mira" would be
      // a promise about a specific person that the table does not make.
      return isParty(view) ? "Waiting for someone to accept…" : `Waiting for ${other} to accept…`;
    case "active":
      // The seat that is really on turn, not "the other player": at four seats
      // those are different people, and naming the wrong one is worse than
      // saying nothing.
      if (view.turnSeat === me) return "Your turn";
      return view.turnSeat === null ? "Waiting…" : `${playerName(view, view.turnSeat)}'s turn`;
    case "finished": {
      const resigned = resultReason(view) === "resign";
      if (view.winnerSeat === null) return "Draw";
      const iWon = view.winnerSeat === me;
      const won = playerName(view, view.winnerSeat);
      if (iWon) return resigned && view.players.length <= 2 ? `${other} resigned` : "You won 🎉";
      // A concession records the WINNER, not the conceder. At two seats those
      // are the same fact; at four, "You resigned" would be a lie whenever
      // somebody else walked out, so the party game names the winner instead.
      return resigned && view.players.length <= 2 ? "You resigned" : `${won} won${resigned ? " — conceded" : ""}`;
    }
    case "declined":
      return "Invite declined";
    case "expired":
      return "Invite expired";
    case "abandoned":
      return "Game abandoned";
    default:
      return "";
  }
}

/** The hub row's short label — a summary has no state, only seats and flags. */
export function summaryStatus(s: GameSummary): string {
  switch (s.status) {
    case "invited":
      return s.invitedByYou ? (s.playerCount > 2 ? "Awaiting a reply" : "Awaiting reply") : "New invite";
    case "active": {
      if (s.yourTurn) return "Your turn";
      const waitingOn = summaryTurnName(s);
      return waitingOn && waitingOn !== "you" ? `${waitingOn}'s turn` : "Waiting on them";
    }
    case "finished":
      return s.winnerSeat === null ? "Draw" : s.winnerSeat === s.yourSeat ? "Won" : "Lost";
    case "declined":
      return "Declined";
    case "expired":
      return "Expired";
    case "abandoned":
      return "Abandoned";
    default:
      return "";
  }
}

/**
 * The three mutations a surface can perform on a session, plus the ONE move of
 * local optimism (the in-flight cell or disc, painted before the server
 * answers).
 *
 * `view` may be undefined while the query is loading: the hooks are called
 * unconditionally (rules of hooks) and every action guards on the view, so a
 * surface can wire its buttons before the first answer arrives and they simply
 * do nothing until it does.
 *
 * ── ONE PENDING SLOT, THREE SHAPES ──────────────────────────────────────────
 * The in-flight move is stored as the move descriptor it was SENT as
 * (`{ cell }`, `{ column }`, or `{ angle, power, ... }`) rather than as
 * independent counters: only one move can be in flight per session (the
 * server's CAS enforces that anyway). pendingCell / pendingColumn /
 * poolPending are views of that one slot, per kind.
 */
export function useGameActions(view: GameView | undefined) {
  const queryClient = useQueryClient();
  const respond = useGameRespond();
  const move = useGameMove();
  const rematch = useGameRematch();
  const resign = useGameResign();

  /**
   * The move in flight — painted now, reconciled by the answer (or a refetch).
   *
   * The descriptor and the SLOT it is remembered in are two different things,
   * and conflating them once cost chess its moves: the body sent to the server
   * must be the engine's own wire shape (`{ from, to }`), while the pending
   * paint needs to know which kind it is holding (`{ chess: … }`). Wrapping the
   * move to satisfy the second sent a body the chess engine's strict schema
   * refused. `slot` says where to remember it; the descriptor travels un-wrapped.
   */
  const [pending, setPending] = useState<{ slot: "cell" | "column" | "chess" | "uno" | "backgammon" | "estates" | null; value: unknown } | null>(
    null
  );

  /**
   * Send one move. The descriptor goes to the server verbatim: it is the
   * engine's own wire shape, and the engine's schema on the server is the only
   * validator — no field here is trusted to mean anything.
   */
  const send = (descriptor: unknown, slot: "cell" | "column" | "chess" | "uno" | "backgammon" | "estates" | null = null) => {
    if (!view || view.status !== "active" || pending !== null || move.isPending) return;
    if (view.yourSeat === null || view.turnSeat !== view.yourSeat) return;
    setPending({ slot, value: descriptor });
    move.mutate(
      { gameId: view.id, move: descriptor as unknown as Record<string, unknown> },
      {
        onSettled: () => setPending(null),
        onError: (err) => {
          /**
           * A 409 is not a failure — it is news. The board this tap was aimed
           * at is not the board the server has, and the server's own sentence
           * says exactly that ("The game has moved on — refetching the latest
           * position."), so it is delivered as information rather than as a red
           * error about a move that was never wrong.
           *
           * It is also REFETCHED here rather than left to the frame: the frame
           * that heals a conflict belongs to the move that beat ours, and a
           * client that missed it would sit on a stale board until something
           * else happened. The refetch is idempotent and the frame's own
           * invalidation is harmless if it lands too.
           *
           * The stale mutation is never replayed — the position may no longer
           * have that cell or column free, and only the person looking at the
           * new board can choose the next move.
           */
          const conflicted = err instanceof ApiError && err.status === 409;
          if (conflicted) {
            void queryClient.invalidateQueries({ queryKey: gameKeys.game(view.id) });
            void queryClient.invalidateQueries({ queryKey: gameKeys.games });
            toastInfo(err instanceof Error ? err.message : "The game has moved on — updating the board.");
            return;
          }
          toastBad(err instanceof Error ? err.message : "Couldn't play that move");
        },
      }
    );
  };

  /** Tic-tac-toe: play a cell. */
  const play = (cell: number) => send({ cell }, "cell");

  /**
   * Connect 4: drop into a column. The CLIENT's job ends at naming the column —
   * the landing row is the server's to compute, and the board paints its
   * optimistic disc from the shared engine purely as a guess that the next
   * authoritative view replaces.
   */
  const playColumn = (column: number) => send({ column }, "column");

  /** 8-ball pool: fire one shot. Angles/power/placement are engine-validated. */
  const playPool = (shot: EightBallMove) => send(shot);

  /**
   * Chess: one move, as two squares (and a promotion piece when there is one).
   * Legality is the engine's call on the server; the board only ever sends a
   * move the same engine module already listed, so a refusal is a stale board
   * and not a player error. The move travels as itself — see the slot note on
   * `send` for the bug that wrapping it once caused.
   */
  const playChess = (move: ChessMove) => send(move, "chess");
  /** Hokm, either variant: the descriptor is the engine's own wire shape. */
  const playHokm = (move: HokmMove | Hokm2Move) => send(move);
  /** UNO, either variant: likewise — `{action:"play", card, color?}` is the move. */
  const playUno = (move: UnoMove) => send(move, "uno");
  /**
   * Backgammon: a checker move (`{action:"play", from, die}`) or the pass a
   * player with nothing to play has to make. The board never computes where a
   * checker lands — the engine owns the geometry, so a destination the board
   * painted and the destination the server used cannot disagree.
   */
  const playBackgammon = (move: BackgammonMove) => send(move, "backgammon");
  /**
   * Estates: one descriptor of the engine's verbs — roll, buy, bid, the
   * ledger verbs, a trade's two lines. The board only ever sends what the
   * SHARED engine's hints just listed for this exact view, so a refusal is a
   * stale board, never a player error. The trade composer's envelope travels
   * verbatim: the route's schema is the only validator that touches it.
   */
  const playEstates = (move: EstatesWireMove) => send(move, "estates");

  /** The wire shape of every Estates move — re-declared client-side so the
   *  board never imports the server's zod module. */
  type EstatesWireMove =
    | { action: "roll" | "pay-fine" | "use-key" | "buy" | "pass" | "fold" | "end" }
    | { action: "bid"; amount: number }
    | { action: "build" | "sell" | "mortgage" | "redeem"; space: number }
    | { action: "trade-offer"; to: number; giveMoney?: number; giveSpaces?: number[]; giveKeys?: number; takeMoney?: number; takeSpaces?: number[]; takeKeys?: number }
    | { action: "trade-answer"; accept: boolean };

  const answer = (action: "accept" | "decline") => {
    if (!view) return;
    const acceptedId = view.id;
    respond.mutate(
      { gameId: acceptedId, action },
      {
        onSuccess: () => {
          if (action === "accept" && typeof window !== "undefined") {
            window.dispatchEvent(
              new window.CustomEvent("matchat:open-game", { detail: { gameId: acceptedId } })
            );
          }
        },
        onError: (err) => {
          toastBad(err instanceof Error ? err.message : "Couldn't answer the invite");
        },
      }
    );
  };

  /**
   * One idempotency key per ATTEMPT at one game.
   *
   * The route and `rematchGame` already replay a clientKey (the same
   * messages.client_key mechanism a challenge uses); until now the rematch
   * button was the one surface that never sent one, so a retry after a lost
   * response — or a "Play again" tapped on the card and on the hub sheet for
   * the same finished game — landed as two invites in the same chat. The key
   * is minted on the first press of an attempt and DROPPED once the invite
   * exists, which is what keeps the replay from becoming a cage: a later,
   * deliberate rematch of the same finished game starts a new game rather
   * than being handed the old one back.
   */
  const rematchKey = useRef<{ gameId: string; key: string } | null>(null);
  const proposeRematch = () => {
    if (!view) return;
    if (rematchKey.current?.gameId !== view.id) {
      rematchKey.current = { gameId: view.id, key: crypto.randomUUID() };
    }
    const clientKey = rematchKey.current.key;
    rematch.mutate(
      { gameId: view.id, clientKey },
      {
        onSuccess: () => {
          if (rematchKey.current?.gameId === view.id) rematchKey.current = null;
        },
        onError: (err) => {
          toastBad(err instanceof Error ? err.message : "Couldn't propose a rematch");
        },
      }
    );
  };

  /** Concede an active game. The server records it as a finished loss. */
  const giveUp = () => {
    if (!view || view.status !== "active") return;
    resign.mutate(view.id, {
      onError: (err) => {
        toastBad(err instanceof Error ? err.message : "Couldn't resign");
      },
    });
  };

  const playable =
    !!view &&
    view.status === "active" &&
    view.yourSeat !== null &&
    view.turnSeat === view.yourSeat &&
    pending === null &&
    !move.isPending;

  const invited = view?.status === "invited";
  /**
   * The two sides of a pending invite, both read off the server's seats.
   * `isInvitee` answers the invite; `isInviter` withdraws it — the same
   * mutation, because the queries layer treats a decline from the creator as a
   * cancellation of their own offer.
   */
  const isInvitee = invited && view !== undefined && view.createdBySeat !== view.yourSeat;
  const isInviter = invited && view !== undefined && view.createdBySeat === view.yourSeat;

  return {
    respond,
    move,
    rematch,
    resign,
    pendingCell: pending?.slot === "cell" ? (pending.value as number) : null,
    pendingColumn: pending?.slot === "column" ? (pending.value as number) : null,
    /** A shot is remembered as itself (it has no single key), so any un-slotted
        pending move belongs to the pool board. */
    poolPending: (pending !== null && pending.slot === null) || move.isPending,
    /** The chess move in flight, so the board can paint one step ahead. */
    chessPending: pending?.slot === "chess" ? (pending.value as ChessMove) : null,
    playChess,
    playHokm,
    playUno,
    playBackgammon,
    playEstates,
    play,
    playColumn,
    playPool,
    answer,
    proposeRematch,
    giveUp,
    playable,
    isInvitee,
    isInviter,
  };
}
