/**
 * The computer-opponent registry — the games half of what ENGINES is.
 *
 * ENGINES answers "what ARE the rules of kind X"; this registry answers
 * "can a computer play kind X, and how". The split matters for the same
 * reason the engine contract does: a kind gains a bot by adding one entry
 * here (a pure strategy module beside its engine), and NO route, schema,
 * realtime or card code changes — the query layer asks `botFor(kind)` and
 * the client asks `hasBot(kind)`/`BOT_MODES`, both of which read only this
 * file. A kind with no entry here simply has no "vs Computer" button; the
 * rest of the game system never even knows the question was asked.
 *
 * Leaf module by contract, like bot.ts and index.ts: no drizzle, no React,
 * no Next — the strategies it holds are pure functions, so this file ships
 * in the client bundle (which needs the mode list for the picker) without
 * dragging the database in.
 */
import type { GameKind } from "./types";
import type { BotStrategy } from "./bot";
import { chessBot } from "./chess-bot";
import { estatesBot } from "./estates/bot";

export type { BotStrategy };

/**
 * The one place a kind announces it is playable by the computer. Keys are
 * the registry's kind literals; a kind missing here is simply not in the
 * "vs Computer" list — there is no per-kind code anywhere else.
 */
export const BOTS: Partial<Record<GameKind, BotStrategy>> = {
  chess: chessBot,
  estates: estatesBot,
};

export function botFor(kind: string): BotStrategy | null {
  return BOTS[kind as GameKind] ?? null;
}

/** The client's one question: does this kind have a computer opponent? */
export function hasBot(kind: string): boolean {
  return botFor(kind) !== null;
}
