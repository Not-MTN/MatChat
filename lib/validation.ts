import { z } from "zod";
import { MAX_MESSAGES_PER_PAGE, MAX_SEARCH_RESULTS } from "@/lib/queries";

/**
 * Request validation schemas.
 *
 * Every id in this schema is a Postgres `uuid` column, so an unvalidated id
 * reaching a query fails as "invalid input syntax for type uuid" — a 500. Validating
 * here turns that into a 400 with a useful message.
 */

/** Hard cap on a single message body. Stored in a `text` column, so this is a
 *  product/abuse limit rather than a database one. */
export const MAX_MESSAGE_LENGTH = 4000;

export const createChatSchema = z.object({
  userId: z.uuid("userId must be a valid user id"),
});

export const sendMessageSchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  content: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`),
});

export const listMessagesQuerySchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  limit: z.coerce.number().int().min(1).max(MAX_MESSAGES_PER_PAGE).optional(),
});

/**
 * Deliberately lenient: a too-short `q` yields an empty result rather than a
 * 400, because the client searches on every keystroke.
 */
export const searchUsersQuerySchema = z.object({
  q: z.string().max(100).optional().default(""),
  limit: z.coerce.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
});
