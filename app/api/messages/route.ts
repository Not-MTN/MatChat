import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  createMessage,
  isParticipant,
  listMessageRevisions,
  listMessages,
  listMessagesSince,
} from "@/lib/queries";
import { mergeMessages } from "@/lib/chat-format";
import { listMessagesQuerySchema, sendMessageSchema } from "@/lib/validation";
import { forbidden, readBody, readQuery, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/messages?chatId=… — messages of a chat, oldest-first.
 *
 * Two modes:
 *   • no cursor  → the most recent `limit` messages (initial thread load)
 *   • after + afterId → only messages newer than that keyset cursor (polling)
 *
 * Authorization is a participant check before any read: a valid-looking chatId
 * belonging to someone else must not leak history.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = readQuery(req, listMessagesQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, limit, after, afterId, revisionsSince } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const rows =
    after && afterId
      ? await listMessagesSince(db, chatId, { createdAt: after, id: afterId }, limit)
      : await listMessages(db, chatId, limit ?? DEFAULT_MESSAGES_PER_PAGE);

  // On a poll, also pick up edits and deletes to messages the client already
  // holds. The forward cursor structurally cannot return those: it only walks
  // towards newer (createdAt, id) pairs, while an edit mutates an older row.
  if (revisionsSince) {
    const revised = await listMessageRevisions(db, chatId, revisionsSince, limit);
    // mergeMessages dedupes by id, so a row that is both new *and* revised
    // appears once.
    return NextResponse.json(mergeMessages(rows, revised));
  }

  return NextResponse.json(rows);
}

/**
 * POST /api/messages — send a message into a chat the caller belongs to.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, sendMessageSchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, content, replyToId } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const message = await createMessage(db, chatId, user.id, content, replyToId);
  return NextResponse.json(message, { status: 201 });
}
