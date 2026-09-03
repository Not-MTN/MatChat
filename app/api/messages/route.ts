import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  createMessage,
  isParticipant,
  listMessages,
} from "@/lib/queries";
import { listMessagesQuerySchema, sendMessageSchema } from "@/lib/validation";
import { forbidden, readBody, readQuery, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/messages?chatId=…&limit=… — recent messages of a chat, oldest-first.
 *
 * Authorization is a participant check before any read: a valid-looking chatId
 * belonging to someone else must not leak history.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = readQuery(req, listMessagesQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, limit } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const rows = await listMessages(db, chatId, limit ?? DEFAULT_MESSAGES_PER_PAGE);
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

  const { chatId, content } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const message = await createMessage(db, chatId, user.id, content);
  return NextResponse.json(message, { status: 201 });
}
