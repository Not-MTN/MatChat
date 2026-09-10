import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getDraft, saveDraft } from "@/lib/queries";
import { badRequest, readBody, requireUnlockedUser } from "@/lib/api";
import { draftSchema } from "@/lib/validation";

/**
 * GET /api/drafts/[chatId] — the caller's own un-sent text for this chat.
 *
 * A draft is private scratch, not conversation content, but it is still gated
 * behind the two-step check like every other per-chat read: the draft is often
 * a reply the user was composing, and it is served to nobody but its owner.
 * No membership test applies — the lookup is (user, chat), and a draft for a
 * chat the user has left is still theirs and dies with the chat's cascade.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(_req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const { chatId } = await ctx.params;
  if (!z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  const content = await getDraft(db, user.id, chatId);
  return NextResponse.json({ content });
}

/**
 * PUT /api/drafts/[chatId] — save (or clear) the caller's draft.
 *
 * An empty body's content clears the draft; that is the autosave's way of saying
 * "the composer emptied or the send succeeded". The write is an upsert, so the
 * request is idempotent: a retry after a lost response writes the same row, and
 * a second device's later save simply wins.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "draftSave", `user:${user.id}`);
  if (limited) return limited;

  const { chatId } = await ctx.params;
  if (!z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  const parsed = await readBody(req, draftSchema);
  if (!parsed.ok) return parsed.response;

  const result = await saveDraft(db, user.id, chatId, parsed.data.content);
  return NextResponse.json({ ok: true, result });
}
