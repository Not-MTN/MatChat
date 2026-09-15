import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, readBody, badRequest, notFound } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { gameRespondSchema } from "@/lib/games/schemas";
import { respondToGame } from "@/lib/games/queries";

/**
 * Answer an invite: POST /api/games/[id]/respond — `{ action: "accept"|"decline" }`.
 *
 * Accept is the transition that starts the session (`invited → active`, one CAS
 * UPDATE), and only the non-creator can do it: a second player who never chose
 * to play is not a game. Decline is terminal for the invite. Both land on the
 * SAME invited row, so the second answer to arrive loses the CAS and gets a
 * 409 — an accept racing a decline resolves to exactly one verdict.
 *
 * The card message itself is never edited: a frame names the game, and the
 * client re-renders the card from the fresh GameView (the "message-update is
 * for the message" rule — a game transition changes no message row).
 *
 * Every failure that means "this invite cannot be answered by you anymore" is a
 * 409 with a human error: expired, already answered, wrong seat (you cannot
 * accept your own invite), retired kind. The 409/404 split follows the poll
 * precedent — a session you were never part of is a 404, a state that refused
 * your legitimate request is a 409.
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

  const parsed = await readBody(req, gameRespondSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const outcome = await respondToGame(db, id, user.id, parsed.data.action);
    if (!outcome.ok) {
      if (outcome.reason === "not-found") return notFound("Game");
      const message =
        outcome.reason === "expired"
          ? "That invite has expired."
          : outcome.reason === "not-invited-party"
            ? "Only the invited player can accept this invite."
            : outcome.reason === "unknown-kind"
              ? "This game is no longer available."
              : "That invite has already been answered.";
      return NextResponse.json({ error: message, code: "game-conflict" }, { status: 409 });
    }
    return NextResponse.json({ ok: true, game: outcome.view });
  } catch (error) {
    logger.error("game respond failed", error, { code: "game_respond_failed" });
    return NextResponse.json({ error: "Failed to answer invite" }, { status: 500 });
  }
}
