import { logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { deleteMessageAttachments, getMessageForUser, isSecretChat, softDeleteMessage, updateMessageContent } from "@/lib/queries";
import { forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";
import { deleteObject } from "@/lib/storage";
import { updateMessageSchema } from "@/lib/validation";

async function readMessageId(ctx: { params: Promise<{ id: string }> }): Promise<string | null> {
  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  return parsed.success ? id : null;
}

/** PATCH /api/messages/[id] — edit your own non-deleted text message. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: messageMutate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "messageMutate", `user:${user.id}`);
  if (limited) return limited;

  const messageId = await readMessageId(ctx);
  if (!messageId) return notFound("Message");

  const parsed = await readBody(req, updateMessageSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await getMessageForUser(db, messageId, user.id);
  if (!existing) return notFound("Message");
  if (existing.senderId !== user.id) return forbidden();

  // Editing stores the edited text in `messages.content`, and in a secret chat
  // the client's plaintext must never reach that column — the edit body would
  // have to be re-encrypted first. Editing is therefore refused here (and the
  // client hides the control) rather than risking a plaintext write.
  if (await isSecretChat(db, existing.chatId)) {
    return NextResponse.json({ error: "Secret messages can't be edited" }, { status: 403 });
  }

  const message = await updateMessageContent(db, messageId, user.id, parsed.data.content);
  if (!message) return notFound("Message");
  await notifyChat(db, message.chatId, "message-update", { message });
  return NextResponse.json(message);
}

/** DELETE /api/messages/[id] — soft-delete your own message. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: messageMutate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "messageMutate", `user:${user.id}`);
  if (limited) return limited;

  const messageId = await readMessageId(ctx);
  if (!messageId) return notFound("Message");

  const existing = await getMessageForUser(db, messageId, user.id);
  if (!existing) return notFound("Message");
  if (existing.senderId !== user.id) return forbidden();

  const message = await softDeleteMessage(db, messageId, user.id);
  if (!message) return notFound("Message");

  // Drop the attachment metadata rows and delete their bytes from storage so a
  // deleted message doesn't leave orphaned files behind. Best-effort: if object
  // removal fails we still return the deleted message, never a 500 on delete.
  try {
    const keys = await deleteMessageAttachments(db, messageId);
    for (const key of keys) await deleteObject(key);
  } catch (err) {
    logger.error("attachment cleanup failed after a message was removed", err, { code: "attachment_cleanup_failed" });
  }

  await notifyChat(db, message.chatId, "message-update", { message });

  return NextResponse.json(message);
}
