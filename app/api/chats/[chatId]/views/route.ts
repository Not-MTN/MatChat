import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { recordMessageViews } from "@/lib/queries";
import { recordViewsSchema } from "@/lib/validation";
import { badRequest, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/chats/[chatId]/views — record that the caller has seen these posts.
 *
 * Used by channels to show an author how many people read each broadcast. The
 * write is idempotent (unique index on message+user) and membership is checked
 * inside recordMessageViews, so a stranger cannot inflate anyone's numbers or
 * learn whether a message id exists.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: messageViews. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "messageViews", `user:${user.id}`);
  if (limited) return limited;

  const raw = Array.isArray((await params).chatId)
    ? ((await params).chatId as string[])[0]
    : ((await params).chatId as string | undefined);
  const chatId = z.uuid().safeParse(raw);
  if (!chatId.success) return badRequest("Invalid chat id");

  const parsed = await readBody(req, recordViewsSchema);
  if (!parsed.ok) return parsed.response;

  const recorded = await recordMessageViews(
    db,
    chatId.data,
    user.id,
    parsed.data.messageIds
  );
  return NextResponse.json({ recorded });
}
