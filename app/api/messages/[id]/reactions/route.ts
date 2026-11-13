import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { toggleReaction } from "@/lib/queries";
import { notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";
import { reactionSchema } from "@/lib/validation";

async function readMessageId(ctx: { params: Promise<{ id: string }> }): Promise<string | null> {
  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  return parsed.success ? id : null;
}

/** POST /api/messages/[id]/reactions — toggle one emoji reaction by current user. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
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

  const parsed = await readBody(req, reactionSchema);
  if (!parsed.ok) return parsed.response;

  const message = await toggleReaction(
    db,
    messageId,
    user.id,
    parsed.data.emoji,
    Boolean(parsed.data.isSuper)
  );
  if (!message) return notFound("Message");
  await notifyChat(db, message.chatId, "message-update", { message });
  return NextResponse.json(message);
}
