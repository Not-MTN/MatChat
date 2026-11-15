import { NextRequest, NextResponse } from "next/server";
import { recentActivity } from "@/lib/activity";
import { requireUnlockedUser } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";

/**
 * GET /api/activity — mentions and replies from the last 30 days, plus games
 * waiting on the viewer.
 *
 * Read-only, but not free: one call walks up to 200 message rows and the viewer's
 * games, so it carries its own bucket. Without one this is the cheapest way to
 * make a database do repeated work — the request needs no body, no ids and no
 * state, which is exactly the shape a script likes.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "activityFeed", `user:${gate.user.id}`);
  if (limited) return limited;
  const result = await recentActivity(db, gate.user.id, gate.user.username ?? "");
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
