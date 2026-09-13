import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { readByForMessage } from "@/lib/queries";
import { badRequest, notFound, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/chats/[chatId]/read-by?messageId=… — who has read one message.
 *
 * The double tick answers "has everybody seen this?". This answers the
 * follow-up a group actually asks: *who*. It is offered on a message you sent,
 * and only on one you sent — readByForMessage refuses anything else, so a
 * stranger cannot use this route to enumerate a conversation's audience.
 *
 * Members who have receipts turned off come back in their own list rather than
 * being folded into "unread". Reporting them as unread would publish the one
 * thing they asked to keep private, in the opposite direction.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: readReceipt, shared with the marker write this panel
  // explains. See LIMITS in lib/rate-limit.ts for why it is metered at all.
  const limited = await enforceLimit(db, "readReceipt", `user:${user.id}`);
  if (limited) return limited;

  const { chatId } = await ctx.params;
  if (!z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  const messageId = req.nextUrl.searchParams.get("messageId");
  if (!messageId || !z.uuid().safeParse(messageId).success) {
    return badRequest("Invalid message id");
  }

  const result = await readByForMessage(db, chatId, messageId, user.id);
  /*
   * 404 for both "not in this chat" and "not yours". They are deliberately
   * indistinguishable: a separate 403 for the second case would confirm that a
   * guessed message id exists, which is exactly what probing wants to learn.
   */
  if (!result) return notFound("Message");

  return NextResponse.json(result);
}
