import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { updatePresence } from "@/lib/queries";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/presence — called periodically by an open client to mark the user
 * as online and refresh their last-seen. Privacy settings then decide who is
 * allowed to actually see that activity.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // One bucket per user: presence. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "presence", `user:${user.id}`);
  if (limited) return limited;

  await updatePresence(db, user.id);
  return NextResponse.json({ ok: true });
}
