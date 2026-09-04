import { NextResponse } from "next/server";
import { db } from "@/lib/db";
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

  await updatePresence(db, user.id);
  return NextResponse.json({ ok: true });
}
