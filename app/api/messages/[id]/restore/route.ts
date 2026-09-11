import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getMessageForUser, isSecretChat, restoreMessage } from "@/lib/queries";
import { forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";
import { restoreMessageSchema } from "@/lib/validation";

/**
 * POST /api/messages/[id]/restore — undo a soft delete of your own message.
 *
 * Deleting clears the stored text (and removes attachment bytes), so the client
 * supplies the text it is restoring. Only the sender can do this, and only
 * while the message is still soft-deleted.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: messageMutate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "messageMutate", `user:${user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  if (!parsedId.success) return notFound("Message");

  const parsed = await readBody(req, restoreMessageSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await getMessageForUser(db, parsedId.data, user.id);
  if (!existing) return notFound("Message");
  if (existing.senderId !== user.id) return forbidden();
  if (!existing.deletedAt) return NextResponse.json({ error: "Message is not deleted" }, { status: 409 });

  // Restoring hands the client-supplied text back to `messages.content` — in a
  // secret chat that would write plaintext onto the server. Refused; a deleted
  // secret message stays deleted on this device's copy.
  if (await isSecretChat(db, existing.chatId)) {
    return NextResponse.json({ error: "Deleted secret messages can't be restored" }, { status: 403 });
  }

  const message = await restoreMessage(db, parsedId.data, user.id, parsed.data.content);
  if (!message) return notFound("Message");
  await notifyChat(db, message.chatId, "message-update", { message });
  return NextResponse.json(message);
}
