import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { listMessageEdits } from "@/lib/queries";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/messages/[id]/edits — the edit history of a text message, oldest first.
 *
 * Readable by any participant of the message's chat (history is part of what the
 * bubble shows with its "edited" mark, not private scratch). A missing message,
 * a deleted message, and a message in a chat the caller is not part of all
 * collapse to 403, so a stranger cannot use the answer to probe message ids.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return forbidden();

  const edits = await listMessageEdits(db, id, user.id);
  if (!edits) return forbidden();

  return NextResponse.json({ edits });
}
