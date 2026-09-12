import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { recommendFor } from "@/lib/music/recommend";

/**
 * GET /api/music/recommend — "Made for you".
 *
 * Personalised from the caller's own plays + liked songs (never another
 * user's), served through the same free catalog searches as the search box.
 * Every item ships a `reason` string; the UI shows it verbatim.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicSearch", `user:${user.id}`);
  if (limited) return limited;

  const result = await recommendFor(db, user.id, { limit: 18 });
  return NextResponse.json(result);
}
