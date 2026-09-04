import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  getMessageChatId,
  isParticipant,
  listReactionsForMessages,
  toggleReaction,
} from "@/lib/queries";
import { listReactionsQuerySchema, toggleReactionSchema } from "@/lib/validation";
import { forbidden, notFound, readBody, readQuery, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/reactions?messageIds=a,b,c — reaction tallies for a batch of
 * messages, grouped by message id.
 *
 * Batched on purpose: the thread view renders a page of messages at once, so a
 * per-message endpoint would turn one page load into fifty requests. The
 * response is `{ [messageId]: [{ emoji, count, mine }] }`.
 *
 * Authorization: every requested message must belong to a chat the caller is a
 * participant of. Ids are grouped by chat first so the membership check is one
 * query per distinct chat (normally exactly one), not one per message.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = readQuery(req, listReactionsQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { messageIds } = parsed.data;

  const chatIds = new Set<string>();
  for (const id of messageIds) {
    const chatId = await getMessageChatId(db, id);
    // An unknown id is silently skipped rather than 404-ing the whole batch:
    // a message can be deleted between the thread render and this request.
    if (chatId) chatIds.add(chatId);
  }

  for (const chatId of chatIds) {
    if (!(await isParticipant(db, chatId, user.id))) return forbidden();
  }

  const map = await listReactionsForMessages(db, messageIds, user.id);
  return NextResponse.json(map);
}

/**
 * POST /api/reactions — toggle one emoji on one message.
 *
 * Idempotent by design: reacting with an emoji you already used removes it, so
 * the client never has to track which direction to send. Returns the message's
 * complete new tally so the UI can replace its optimistic state with the truth
 * in a single round trip.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, toggleReactionSchema);
  if (!parsed.ok) return parsed.response;

  const { messageId, emoji } = parsed.data;

  const chatId = await getMessageChatId(db, messageId);
  if (!chatId) return notFound("Message");
  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const reactions = await toggleReaction(db, messageId, user.id, emoji);
  return NextResponse.json({ messageId, reactions });
}
