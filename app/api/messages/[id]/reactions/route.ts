import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { messageReactionRoster, toggleReaction } from "@/lib/queries";
import { notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";
import { reactionSchema } from "@/lib/validation";

async function readMessageId(ctx: { params: Promise<{ id: string }> }): Promise<string | null> {
  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  return parsed.success ? id : null;
}

/** POST /api/messages/[id]/reactions — toggle one emoji reaction by current user. */
/**
 * GET /api/messages/[id]/reactions — who reacted, with what.
 *
 * The bubble already shows COUNTS, aggregated server-side. It could not show
 * the people: "3 👍" is a number, and tapping it did nothing. This is the
 * roster behind that number, scoped the same way the message itself is — the
 * caller must be able to read the message's chat, and that check is the same
 * membership join used everywhere else rather than a second authorization
 * model invented here.
 *
 * One row per (emoji, person), ordered by emoji then by who arrived first, so
 * the sheet can group them without sorting on the client.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const id = await readMessageId(ctx);
  if (!id) return notFound();

  const roster = await messageReactionRoster(db, user.id, id);
  if (!roster) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(roster);
}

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
