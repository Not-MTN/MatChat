import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  createMessage,
  getMessageOwnership,
  isParticipant,
  listMessages,
  listMessagesSince,
  mayPostInChat,
} from "@/lib/queries";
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

  const { chatId, limit, after, afterId } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const rows =
    after && afterId
      ? await listMessagesSince(db, chatId, user.id, { createdAt: after, id: afterId }, limit)
      : await listMessages(db, chatId, user.id, limit ?? DEFAULT_MESSAGES_PER_PAGE);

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

  const { chatId, content, type, replyToId, attachments } = parsed.data;

  // Members of a DM/group may post; in a broadcast channel only the owner may.
  const post = await mayPostInChat(db, chatId, user.id);
  if (post !== "ok") return forbidden();
  if (replyToId) {
    // A single metadata read validates the target (exists + belongs to this
    // chat); the fully hydrated preview is built inside createMessage.
    const target = await getMessageOwnership(db, replyToId);
    if (!target || target.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  const message = await createMessage(db, chatId, user.id, content?.trim() || null, {
    type: type ?? (attachments && attachments.length ? attachments[0].type : "text"),
    replyToId,
    attachments: attachments?.length ? attachments : undefined,
  });
  return NextResponse.json(message, { status: 201 });
}
