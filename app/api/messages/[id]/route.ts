import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { deleteMessageAttachments, getMessageOwnership, softDeleteMessage, updateMessageContent } from "@/lib/queries";
import { forbidden, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
import { deleteObject } from "@/lib/storage";
import { updateMessageSchema } from "@/lib/validation";

async function readMessageId(ctx: { params: Promise<{ id: string }> }): Promise<string | null> {
  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  return parsed.success ? id : null;
}

/**
 * One cheap metadata read answers both route questions (does it exist? is it
 * mine?) without the fully hydrated row — edits and deletes each used to pay
 * for three extra queries here that the query layer then repeated.
 */
async function requireOwnEditableMessage(
  messageId: string | null,
  userId: string
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  if (!messageId) return { ok: false, response: notFound("Message") };
  const meta = await getMessageOwnership(db, messageId);
  if (!meta || meta.deletedAt) return { ok: false, response: notFound("Message") };
  if (meta.senderId !== userId) return { ok: false, response: forbidden() };
  return { ok: true };
}

/** PATCH /api/messages/[id] — edit your own non-deleted text message. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const messageId = await readMessageId(ctx);

  const parsed = await readBody(req, updateMessageSchema);
  if (!parsed.ok) return parsed.response;

  const guard = await requireOwnEditableMessage(messageId, user.id);
  if (!guard.ok) return guard.response;

  const message = await updateMessageContent(db, messageId!, user.id, parsed.data.content);
  if (!message) return notFound("Message");
  return NextResponse.json(message);
}

/** DELETE /api/messages/[id] — soft-delete your own message. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const messageId = await readMessageId(ctx);

  const guard = await requireOwnEditableMessage(messageId, user.id);
  if (!guard.ok) return guard.response;

  const message = await softDeleteMessage(db, messageId!, user.id);
  if (!message) return notFound("Message");

  // Drop the attachment metadata rows and delete their bytes from storage so a
  // deleted message doesn't leave orphaned files behind. Best-effort: if object
  // removal fails we still return the deleted message, never a 500 on delete.
  try {
    const keys = await deleteMessageAttachments(db, messageId!);
    for (const key of keys) await deleteObject(key);
  } catch (err) {
    console.error("attachment cleanup failed:", err);
  }

  return NextResponse.json(message);
}
