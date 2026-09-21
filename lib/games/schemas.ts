import { z } from "zod";
import { GAME_KINDS } from "@/lib/games";
import { BOT_MODES, type BotMode } from "@/lib/games/bot";

/**
 * Wire schemas for the game routes — everything EXCEPT a move body, which is
 * owned by the engine that has to apply it (`GameEngine.moveSchema`). The split
 * is deliberate: these schemas describe the session vocabulary that is the same
 * for every kind (who, which game, accept-or-decline), while "what counts as a
 * move" is kind knowledge and lives beside the rules it validates. A schema
 * here that tried to enumerate moves would be a second source of truth that
 * drifts from the first.
 *
 * They live in lib/games rather than lib/validation.ts for the same reason
 * music's live in lib/music: the feature folder stays self-contained, and
 * lib/validation.ts keeps holding only the chat-vocabulary schemas.
 */

/** `kind` is validated against the LIVE registry, not a frozen literal list. */
const gameKindEnum = z.enum(GAME_KINDS as unknown as [string, ...string[]]);

export const gameChallengeSchema = z
  .object({
    opponentId: z.uuid("opponentId must be a valid user id").optional(),
    /** Hokm is a four-seat partnership game; the other games remain 1v1. */
    opponentIds: z.array(z.uuid()).min(1).max(3).optional(),
    kind: gameKindEnum,
    /**
     * The computer's difficulty — 'easy' | 'medium' | 'hard' | 'impossible'.
     * Sent only when the opponent is the computer; the query layer drops it
     * for a human opponent, so it cannot smuggle a value into a human game.
     */
    aiMode: z.enum(BOT_MODES as unknown as [BotMode, ...BotMode[]]).optional(),
    /**
     * Idempotency key for ONE challenge attempt (the messages.client_key
     * mechanism, scoped to chat+sender): a lost response must not turn a retry
     * into a second invite card.
     */
    clientKey: z.uuid("clientKey must be a uuid").optional(),
  })
  /**
   * A challenge names somebody. `opponentId` became optional when Hokm's
   * `opponentIds` arrived beside it, and the pair quietly made "a challenge
   * against nobody" a body the wire would accept — the query layer refuses it
   * anyway (an empty opponent list fails its own count), but the schema is the
   * layer that says what a challenge IS, so it says so here too.
   */
  .refine(
    (challenge) => challenge.opponentId !== undefined || (challenge.opponentIds?.length ?? 0) > 0,
    { message: "an opponent is required" }
  );

export const gameRespondSchema = z.object({
  action: z.enum(["accept", "decline"]),
});

export const gameRematchSchema = z.object({
  clientKey: z.uuid("clientKey must be a uuid").optional(),
});

/** Resign carries no facts — the game, the player and the verdict are server state. */
export const gameResignSchema = z.object({});

export const gameListQuerySchema = z.object({
  /** "mine" = live games (your turn first); "history" = terminal, keyset-paged. */
  scope: z.enum(["mine", "history"]).optional().default("mine"),
  /** History keyset cursor: only games created before this instant. */
  before: z.iso.datetime("before must be an ISO-8601 timestamp").optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  /** Include the lifetime W/L/D aggregate (one extra COUNT) with the answer. */
  stats: z
    .union([z.literal("1"), z.literal("0")])
    .optional()
    .transform((v) => v === "1"),
});
