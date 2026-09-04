import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getMessageForUser, softDeleteMessage, updateMessageContent } from "@/lib/queries";
import { forbidden, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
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

  const messageId = await readMessageId(ctx);
  if (!messageId) return notFound("Message");

  const parsed = await readBody(req, updateMessageSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await getMessageForUser(db, messageId, user.id);
  if (!existing) return notFound("Message");
  if (existing.senderId !== user.id) return forbidden();

  const message = await updateMessageContent(db, messageId, user.id, parsed.data.content);
  if (!message) return notFound("Message");
  return NextResponse.json(message);
}

/** DELETE /api/messages/[id] — soft-delete your own message. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const messageId = await readMessageId(ctx);
  if (!messageId) return notFound("Message");

  const existing = await getMessageForUser(db, messageId, user.id);
  if (!existing) return notFound("Message");
  if (existing.senderId !== user.id) return forbidden();

  const message = await softDeleteMessage(db, messageId, user.id);
  if (!message) return notFound("Message");
  return NextResponse.json(message);
}
