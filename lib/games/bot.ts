/**
 * The computer opponent — identity and difficulty vocabulary, and nothing else.
 *
 * WHY A REAL USER ROW
 * -------------------
 * `games.turn_user_id`, `games.winner_user_id` and every `game_players` seat
 * are foreign keys into `users`, and the whole read path (hub rows, board
 * legends, versus lines, W/L/D) already joins through that table for names.
 * The cheapest way to make "play the computer" work on every surface at once
 * is therefore NOT a pseudo-seat or a null turn — it is a real user the bot
 * plays behind, with a fixed id so every code path can recognize it.
 *
 * The row itself is provisioned by migration `0041` (guarded INSERT — a
 * username a human registered first loses, and the on-demand ensure in
 * lib/games/queries.ts takes a suffixed name instead of failing the deploy).
 * The bot never signs in, never has a session, and therefore can never be a
 * CALLER of any route: it only ever appears as the opponent.
 *
 * WHAT THIS FILE MUST NOT GROW
 * ----------------------------
 * Leaf module by contract (like types.ts and index.ts): no drizzle, no React,
 * no engine imports. It is imported by BOTH the server query layer and the
 * client components, and the client bundle must stay able to name the
 * opponent it is playing ("vs Computer", the difficulty chip) without
 * dragging a database handle in.
 */
import type { Seat, StateEnvelope } from "./types";

/** The bot's user id — fixed for all time; every bot check compares to this. */
export const BOT_USER_ID = "b305274c-d01b-4434-a617-39d5f6337499";

/** The name the bot's row carries; the versus lines and legends read it. */
export const BOT_LABEL = "Computer";

/** The username the migration tries first (a human may have claimed it). */
export const BOT_USERNAME = "matchat-computer";

/** The email the migration tries first (a human may have claimed it). */
export const BOT_EMAIL = "computer@matchat.local";

export function isBotUser(id: string | null | undefined): boolean {
  return id === BOT_USER_ID;
}

/* ── Difficulty ─────────────────────────────────────────────────────────────
 * The four tiers the user picks when challenging the computer. The values are
 * wire vocabulary (stored on games.ai_mode, sent in the challenge body) and
 * the one place a mode's words live: label (the button) and blurb (the one
 * line of promise under it). Adding a tier means a new entry here, a new
 * strategy profile in the engine's bot module, and the schema's enum follows
 * this array — nothing enumerates them twice.
 */

export const BOT_MODES = ["easy", "medium", "hard", "impossible"] as const;
export type BotMode = (typeof BOT_MODES)[number];

export const BOT_MODE_LABEL: Record<BotMode, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
  impossible: "Impossible",
};

export const BOT_MODE_BLURB: Record<BotMode, string> = {
  easy: "A relaxed beginner — blunders freely, great for learning.",
  medium: "A friendly club player. Plays solid moves, punishes the obvious.",
  hard: "Sharp and patient. Finds your slips and holds on to the advantage.",
  impossible: "The engine at full depth. If you can win, it will be a story.",
};

/**
 * A computer player: one pure function from (position, seat, tier) to move.
 * Lives here (not in ai.ts, which is the registry of strategies) so both the
 * strategies and the registry can name the contract without an import cycle.
 */
export interface BotStrategy {
  /**
   * One reply for `seat` in `state`, per difficulty. `null` means "no legal
   * move" — the caller treats that as the game already being decided rather
   * than an error, the same way the seatOf contract reads null.
   */
  chooseMove(state: StateEnvelope, seat: Seat, mode: BotMode): unknown | null;
}
