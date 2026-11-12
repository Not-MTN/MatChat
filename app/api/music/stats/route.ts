import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { getUserListeningStats, type StatsRange } from "@/lib/music/insights";

/**
 * GET /api/music/stats?range=7d|30d|all
 * Personal Listening Insights ("MatChat Wrapped"): top songs, top artists,
 * listening streak, 24h activity distribution, and sound personality.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const raw = req.nextUrl.searchParams.get("range");
  const range: StatsRange = raw === "7d" || raw === "all" ? raw : "30d";
  const stats = await getUserListeningStats(db, user.id, range);
  return NextResponse.json({ stats });
}
