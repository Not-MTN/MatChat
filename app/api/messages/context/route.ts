import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { listMessagesAround } from "@/lib/queries";
import { forbidden, readQuery, requireUnlockedUser } from "@/lib/api";
import { messageContextQuerySchema } from "@/lib/validation";

/**
 * GET /api/messages/context?chatId&messageId&radius — the window of messages
 * surrounding one message, oldest-first.
 *
 * This is what makes "jump to message" work for a target that is not in the
 * loaded page: replying to something from last month, or tapping the pinned
 * banner. Without it the UI can only scroll to what it already has.
 *
 * listMessagesAround returns null for a non-participant, a missing message, or
 * a message that belongs to a different chat than the one claimed — all three
 * collapse to 403 here so a caller cannot use the distinction to probe which
 * message ids exist.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const parsed = readQuery(req, messageContextQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, messageId, radius } = parsed.data;
  const rows = await listMessagesAround(db, chatId, gate.user.id, messageId, radius);
  if (!rows) return forbidden();

  return NextResponse.json(rows);
}
