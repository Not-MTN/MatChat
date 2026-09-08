import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, readBody, readQuery, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { getMessageForUser, mayPostInChat } from "@/lib/queries";
import { scheduleMessageSchema } from "@/lib/validation";
import { listScheduled, scheduleMessage } from "@/lib/scheduled";
import { increment } from "@/lib/log";

/**
 * The queue of future sends.
 *
 * GET  /api/messages/scheduled[?chatId=…] → this user's pending rows
 * POST /api/messages/scheduled            → queue one
 *
 * A scheduled send is NOT written into `messages` with a future timestamp, which
 * is the tempting design and the wrong one: every read path in the app would then
 * need to remember to exclude it, and one forgotten filter is a message that
 * arrives early. So this route writes to a queue table, and the cron sweep turns a
 * due row into a real send through the same code path as an ordinary POST — the
 * recipient sees one message, not a message plus a ghost.
 *
 * The 30-second lead time in `scheduleMessageSchema` exists because the sweep runs
 * on a minute. Accepting "in five seconds" would promise something the platform
 * cannot keep, and a promise quietly missed is worse than a form that says no.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const parsed = readQuery(req, z.object({ chatId: z.uuid().optional() }));
  if (!parsed.ok) return parsed.response;

  const rows = await listScheduled(db, gate.user.id, parsed.data.chatId ?? null);
  return NextResponse.json({ scheduled: rows }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "messageSchedule", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, scheduleMessageSchema);
  if (!parsed.ok) return parsed.response;
  const { chatId, content, scheduledAt, replyToId } = parsed.data;

  // The same authorization a live send needs, at the time it was queued — and the
  // sweep re-checks it at delivery, because being allowed to post is not a promise
  // that survives an hour, a block, or leaving the group.
  const post = await mayPostInChat(db, chatId, user.id);
  if (post !== "ok") return forbidden();

  if (replyToId) {
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  const entry = await scheduleMessage(db, {
    userId: user.id,
    chatId,
    content,
    scheduledAt: new Date(scheduledAt),
    replyToId: replyToId ?? null,
  });

  increment("scheduled.queued");
  return NextResponse.json({ ok: true, scheduled: entry }, { status: 201 });
}
