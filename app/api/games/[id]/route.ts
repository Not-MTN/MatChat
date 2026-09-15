import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, badRequest, notFound } from "@/lib/api";
import { gameViewForUser } from "@/lib/games/queries";

/**
 * One game session: GET /api/games/[id] → `{ game }` — the per-viewer GameView
 * (seat-relative, so the client never has to compute "is this mine to move").
 *
 * A game the caller is not a player of returns the same 404 as a game that does
 * not exist: the poll route set that precedent ("a poll you cannot see is a
 * poll that isn't there"), and here it is the whole membership model — ids are
 * unguessable, and a probe learns nothing beyond "no".
 *
 * Reading a single game also runs the lazy expiry sweep for it (invited past
 * its deadline → expired, active past the stale horizon or missing a player →
 * abandoned), so the answer is always current without a cron.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const { id: rawId } = await ctx.params;
  const id = z.uuid().safeParse(rawId).data;
  if (!id) return badRequest("Invalid game id");

  try {
    const game = await gameViewForUser(db, id, user.id);
    if (!game) return notFound("Game");
    return NextResponse.json({ game });
  } catch (error) {
    logger.error("game fetch failed", error, { code: "game_fetch_failed" });
    return NextResponse.json({ error: "Failed to load game" }, { status: 500 });
  }
}
