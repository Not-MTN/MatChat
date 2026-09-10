import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { restoreMessageEdit } from "@/lib/queries";
import { forbidden, gateTwoStep, notFound, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/messages/edits/[editId]/restore — restore an older version of your
 * own message.
 *
 * Restoring is the same operation as editing, so it is metered by the same
 * `messageMutate` bucket and gated the same way: the caller must be the
 * message's sender, and the message must still exist (its history is gone once
 * it is deleted). The version being displaced is snapshotted first, so the
 * restore itself joins the history.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ editId: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "messageMutate", `user:${user.id}`);
  if (limited) return limited;

  const { editId } = await ctx.params;
  if (!z.uuid().safeParse(editId).success) return notFound("Edit");

  const message = await restoreMessageEdit(db, editId, user.id);
  if (!message) return forbidden();

  await notifyChat(db, message.chatId, "message-update", { message });
  return NextResponse.json(message);
}
