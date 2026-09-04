import { z } from "zod";
import {
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGES_PER_PAGE,
  MAX_SEARCH_RESULTS,
} from "@/lib/constants";
import { isSupportedEmoji } from "@/lib/emoji";

/**
 * Request validation schemas.
 *
 * Every id in this schema is a Postgres `uuid` column, so an unvalidated id
 * reaching a query fails as "invalid input syntax for type uuid" — a 500.
 * Validating here turns that into a 400 with a useful message.
 */
export { MAX_MESSAGE_LENGTH };

export const createChatSchema = z.object({
  userId: z.uuid("userId must be a valid user id"),
});

const messageBody = z
  .string()
  .trim()
  .min(1, "Message cannot be empty")
  .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`);

export const sendMessageSchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  content: messageBody,
  /** Optional: the message being replied to. Must live in the same chat. */
  replyToId: z.uuid("replyToId must be a valid message id").nullish(),
});

export const editMessageSchema = z.object({
  content: messageBody,
});

export const messageIdParamSchema = z.object({
  id: z.uuid("Invalid message id"),
});

/** PATCH /api/chats/:id — per-participant pin/mute flags. */
export const chatFlagsSchema = z
  .object({
    isPinned: z.boolean().optional(),
    isMuted: z.boolean().optional(),
    /** Mark the conversation read up to now. */
    read: z.literal(true).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "No changes supplied" });

export const listMessagesQuerySchema = z
  .object({
    chatId: z.uuid("chatId must be a valid chat id"),
    limit: z.coerce.number().int().min(1).max(MAX_MESSAGES_PER_PAGE).optional(),
    /** Keyset cursor for polling: only messages newer than this are returned. */
    after: z.iso.datetime("after must be an ISO-8601 timestamp").optional(),
    /** Id of the cursor message; breaks ties when timestamps are identical. */
    afterId: z.uuid("afterId must be a valid message id").optional(),
    /**
     * Also return messages edited or deleted since this moment. Independent of
     * the forward cursor: edits mutate rows the client already has, which no
     * forward cursor can ever surface.
     */
    revisionsSince: z.iso.datetime("revisionsSince must be an ISO-8601 timestamp").optional(),
  })
  // A half-supplied cursor would silently fall back to a full reload, so reject
  // it rather than guessing.
  .refine((v) => (v.after == null) === (v.afterId == null), {
    message: "after and afterId must be provided together",
    path: ["after"],
  });

/**
 * Reactions.
 *
 * The emoji is checked against the curated catalogue in lib/emoji.ts rather
 * than a loose "is it 1-8 characters" rule. Two reasons: an arbitrary string
 * would let a client store text in the reactions table, and any glyph outside
 * the catalogue is one we cannot promise will render on the recipient's device.
 */
export const toggleReactionSchema = z.object({
  messageId: z.uuid("messageId must be a valid message id"),
  emoji: z
    .string()
    .refine((v) => isSupportedEmoji(v), "Unsupported emoji"),
});

export const listReactionsQuerySchema = z.object({
  /** Comma-separated message ids; the thread asks for all of them at once. */
  messageIds: z
    .string()
    .min(1, "messageIds is required")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(
      z
        .array(z.uuid("messageIds must all be valid message ids"))
        .min(1, "messageIds is required")
        .max(MAX_MESSAGES_PER_PAGE, `Cannot request more than ${MAX_MESSAGES_PER_PAGE} messages`)
    ),
});

/**
 * Deliberately lenient: a too-short `q` yields an empty result rather than a
 * 400, because the client searches on every keystroke.
 */
export const searchUsersQuerySchema = z.object({
  q: z.string().max(100).optional().default(""),
  limit: z.coerce.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
});

export const updateProfileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .max(64, "Display name cannot exceed 64 characters")
    .optional(),
  bio: z.string().trim().max(320, "Bio cannot exceed 320 characters").optional(),
  image: z
    .union([
      z.string().trim().max(2048),
      z.literal("").transform(() => null),
      z.null(),
    ])
    .optional(),
});
