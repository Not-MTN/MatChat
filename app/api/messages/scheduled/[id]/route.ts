import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { cancelScheduledMessage } from "@/lib/scheduled";
import { badRequest, notFound, requireUnlockedUser } from "@/lib/api";

/**
 * DELETE /api/messages/scheduled/[id] — cancel a queued message.
 *
 * Ownership is enforced in the delete's own WHERE clause, so a row that is not
 * the caller's simply does not match: nobody else's queued text is read on the
 * way to deciding whether it may be deleted, and a guessed id gets the same 404
 * as a row that was already sent or never existed. There is no "who owns this"
 * oracle here.
 *
 * Only a PENDING row can be cancelled. One that has already been delivered is a
 * message like any other and is deleted through the ordinary path — with the
 * undo window, the audit trail and the notifications that go with it.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const limited = await enforceLimit(db, "messageSchedule", `user:${gate.user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid message id");

  const cancelled = await cancelScheduledMessage(db, parsed.data, gate.user.id);
  if (!cancelled) return notFound("Scheduled message");
  return NextResponse.json({ ok: true });
}
