import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { rejoinChat } from "@/lib/queries";
import { badRequest, notFound, requireUnlockedUser } from "@/lib/api";
import { z } from "zod";

/** See the note on the same helper in `../route.ts`: a bad id is a 400, not a 404. */
async function readChatId(ctx: { params: Promise<{ chatId: string }> }): Promise<string | null> {
  const { chatId } = await ctx.params;
  return z.uuid().safeParse(chatId).success ? chatId : null;
}

/**
 * POST /api/chats/[chatId]/restore — undo "remove chat" (7.9).
 *
 * Removing a chat is the one destructive action in the sidebar, and it used to
 * ask first: a modal with Cancel/Remove over a row you had already decided
 * about. The decision is the same either way, so the modal is now an Undo toast
 * — the row leaves at once, and this route puts the participant row back while
 * the toast is still on screen. It restores membership only: leaving never
 * deleted any content, so there is nothing else to restore.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // Same bucket as leaving: this is the same edit, running backwards, and an
  // undo loop must not be a cheaper way to hammer the endpoint than the action.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await readChatId(ctx);
  if (!chatId) return badRequest("Invalid chat id");

  const ok = await rejoinChat(db, chatId, user.id);
  if (!ok) return notFound("Chat");
  return NextResponse.json({ ok: true });
}
