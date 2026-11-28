import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { fetchActivityFeed, markActivityRead } from "@/lib/activity-feed";
import { readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";

/**
 * GET /api/notifications — the Activity feed (mentions, replies, reactions,
 * joins) with read state, derived at read time (see lib/activity-feed.ts).
 * Complements /api/activity (the reminders-inbox strip): this is the full
 * centre — every source, read marks, deep-link ids.
 *
 * POST /api/notifications — mark items read: { ids: string[] } (stable item
 * ids). Feed items themselves are never written; only marks are.
 */

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "activityFeed", `user:${gate.user.id}`);
  if (limited) return limited;
  const url = new URL(req.url);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "40", 10);
  const feed = await fetchActivityFeed(db, gate.user.id, { limit: Number.isFinite(limitRaw) ? limitRaw : 40 });
  return NextResponse.json(feed, { headers: { "Cache-Control": "no-store" } });
}

const readSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) });

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "activityFeed", `user:${gate.user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, readSchema);
  if (!parsed.ok) return parsed.response;
  await markActivityRead(db, gate.user.id, parsed.data.ids);
  return NextResponse.json({ ok: true });
}
