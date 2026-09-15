import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, readBody, badRequest, notFound } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { gameResignSchema } from "@/lib/games/schemas";
import { resignGame } from "@/lib/games/queries";

/**
 * Resign: POST /api/games/[id]/resign — `{}` → `{ ok, game }` with the finished
 * view (winner = the other seat, reason "resigned").
 *
 * The route is infrastructure by design: the MVP ships no UI for it, but the
 * contract exists so a future "I concede" button and the hub's cleanup story
 * both have a server-side verdict to point at. Resignation is a player choice
 * written as `active → resigned` in one CAS; an already-finished game is a 409.
 * Only `active` games can be resigned — an invite is DECLINED, not resigned,
 * and the distinction keeps the two refusal paths honest in history.
 *
 * Shares the respond bucket: one per game per person, same write shape (CAS +
 * one frame), and a bucket of its own would just be a row in the table nobody
 * ever trips.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "gameRespond", `user:${user.id}`);
  if (limited) return limited;

  const { id: rawId } = await ctx.params;
  const id = z.uuid().safeParse(rawId).data;
  if (!id) return badRequest("Invalid game id");

  const parsed = await readBody(req, gameResignSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const outcome = await resignGame(db, id, user.id);
    if (!outcome.ok) {
      if (outcome.reason === "not-found") return notFound("Game");
      return NextResponse.json(
        { error: "Only a game in progress can be resigned.", code: "game-conflict" },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: true, game: outcome.view });
  } catch (error) {
    logger.error("game resign failed", error, { code: "game_resign_failed" });
    return NextResponse.json({ error: "Failed to resign game" }, { status: 500 });
  }
}
