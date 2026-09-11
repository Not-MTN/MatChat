import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getDraft, saveDraft } from "@/lib/queries";
import { assertAttachmentsReferenceable, retainDraftObjects, UploadError } from "@/lib/uploads";
import { badRequest, readBody, requireUnlockedUser } from "@/lib/api";
import { draftSchema } from "@/lib/validation";

/**
 * GET /api/drafts/[chatId] — the caller's own un-sent composer state for this chat.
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

  const draft = await getDraft(db, user.id, chatId);
  return NextResponse.json({
    content: draft?.content ?? "",
    replyToId: draft?.replyToId ?? null,
    attachments: draft?.attachments ?? [],
  });
}

/**
 * PUT /api/drafts/[chatId] — save (or clear) the caller's draft.
 *
 * The body is the composer's full state — text, an optional reply quote, and any
 * uploaded-but-unsent attachments — so a draft restored on another device comes
 * back as the message it was becoming. Before anything is written, every
 * attachment key is checked against the upload-intent allowlist (the same gate
 * the send path uses), because a draft is a write that references objects and
 * must not be a way to park a reference to somebody else's file. After a save
 * that keeps attachments, their intents are renewed so the cleanup job does not
 * collect the bytes while the draft still points at them.
 *
 * Clearing works like the composer does: an empty body means empty text and no
 * quote and no attachment. The write is an upsert, so a retry after a lost
 * response writes the same row, and a second device's later save simply wins.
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

  const { content, replyToId, attachments } = parsed.data;

  if (attachments?.length) {
    try {
      await assertAttachmentsReferenceable(db, user.id, attachments);
    } catch (err) {
      if (err instanceof UploadError) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
      }
      throw err;
    }
  }

  const result = await saveDraft(db, user.id, chatId, {
    content,
    replyToId: replyToId ?? null,
    attachments: attachments ?? [],
  });

  // A save that still holds objects renews their TTL (the "cleared" path has
  // nothing to renew, and the send path claims them with markIntentsAttached).
  if (result === "saved" && attachments?.length) {
    await retainDraftObjects(
      db,
      user.id,
      attachments.map((a) => a.key).filter((k): k is string => typeof k === "string" && k.length > 0)
    );
  }

  return NextResponse.json({ ok: true, result });
}
