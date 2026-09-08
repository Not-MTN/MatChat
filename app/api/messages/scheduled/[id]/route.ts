import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { cancelScheduled } from "@/lib/scheduled";

/**
 * DELETE /api/messages/scheduled/[id] — take one send back out of the queue.
 *
 * `userId` is part of the update's WHERE clause rather than a check afterwards, so
 * "not yours" and "not there" are the same single indexed statement and the same
 * 404 answer. Nothing is learned about anyone else's queue — including whether a
 * given row id exists at all.
 *
 * A row the sweep has already claimed (status `sending`) cannot be cancelled, and
 * the response says so honestly rather than pretending: at that moment a message
 * is on its way, and a cancel that quietly did nothing would be the worst version
 * of this endpoint.
 */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "messageSchedule", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid id");

  const cancelled = await cancelScheduled(db, parsed.data, user.id);
  if (!cancelled) {
    return NextResponse.json(
      { error: "That message is no longer queued — it may already have been sent." },
      { status: 404 }
    );
  }
  return NextResponse.json({ ok: true, cancelled: true });
}
