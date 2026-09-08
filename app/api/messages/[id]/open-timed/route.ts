import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { openTimedMedia } from "@/lib/queries";
import { badRequest, forbidden, notFound, requireUnlockedUser } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/messages/[id]/open-timed — reveal a timed/self-destructing message.
 *
 * Body (all optional): `{ prepare?: boolean }`.
 *
 * The server owns the clock: the FIRST RECIPIENT to open the media stamps
 * `timedOpenedAt` (once — a racing second opener cannot restart it), the fully
 * hydrated row — attachment bytes included — is returned to the opener, and the
 * same row is broadcast so every other participant's locked tile flips to a
 * live countdown at the same instant. When the window closes, the sweep in
 * GET /api/messages removes the row (and its bytes) for everyone.
 *
 * `prepare: true` is the download-before-open flow: it returns the revealed row
 * WITHOUT starting the clock, so the client can pull the whole file down first
 * — on a poor connection the viewing window must be spent watching the media,
 * not a buffering spinner. The client calls again without `prepare` once the
 * download finishes, and THAT call starts the shared countdown. No frame is
 * broadcast for a prepare: nobody else's view of the tile changes.
 *
 * The sender's own open is a no-op on that clock: they always get their own
 * media back, `started` stays false, and nothing is broadcast. Looking at what
 * you sent must not spend the viewing window you gave somebody else.
 *
 * Authorization is the same participant gate every message read uses; a
 * stranger receives the same 404 they would from any endpoint, so this cannot
 * be used to probe chat membership.
 */
const openTimedBodySchema = z.object({
  prepare: z.boolean().optional(),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: openTimed. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "openTimed", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid message id");

  // An empty body is fine (legacy callers send none at all).
  let prepare = false;
  try {
    const text = await req.text();
    if (text.trim()) {
      const body = openTimedBodySchema.safeParse(JSON.parse(text));
      if (!body.success) return badRequest("Invalid request body");
      prepare = body.data.prepare === true;
    }
  } catch {
    return badRequest("Request body must be valid JSON");
  }

  const result = await openTimedMedia(db, parsed.data, user.id, { prepare });
  if (!result.ok) {
    if (result.reason === "not-found") return notFound("Message");
    if (result.reason === "expired") {
      return NextResponse.json({ error: "This media has expired" }, { status: 410 });
    }
    return forbidden();
  }

  // Tell the whole chat that the clock is running: threads already open splice
  // the revealed row in place of the locked tile via the realtime snapshot.
  // Skipped when this call started nothing (the sender re-reading their own
  // media, or a prepare that deliberately leaves the clock idle) — there is no
  // new state for anybody else to see.
  if (result.started) {
    await notifyChat(db, result.message.chatId, "message", { message: result.message });
  }

  return NextResponse.json(result.message);
}
