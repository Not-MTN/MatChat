import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getPinnedMessage } from "@/lib/queries";
import { badRequest, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/chats/[chatId]/pinned — the chat's current pinned message, or null.
 *
 * The pin already existed in the schema and could be set, but nothing ever read
 * it back, so a pinned message was invisible unless you happened to scroll to
 * it. This is the banner's data source.
 *
 * getPinnedMessage does its own participant check and returns null for a
 * non-member, so an outsider gets a well-formed `{ message: null }` rather than
 * a signal about whether the chat exists or has a pin.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.chatId) ? resolved.chatId[0] : resolved.chatId;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid chat id");

  const message = await getPinnedMessage(db, parsed.data, gate.user.id);
  return NextResponse.json({ message: message ?? null });
}
