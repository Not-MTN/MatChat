import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, readBody, badRequest, notFound } from "@/lib/api";
import { announceMessage } from "@/lib/send";
import { enforceLimit } from "@/lib/rate-limit";
import { kindLabel } from "@/lib/games";
import { gameRematchSchema } from "@/lib/games/schemas";
import { rematchGame } from "@/lib/games/queries";

/**
 * Rematch: POST /api/games/[id]/rematch — `{ clientKey? }` → 201 with the NEW
 * invite `{ ok, chatId, game, message, existed }` (200 on an idempotent replay).
 *
 * A rematch is a fresh challenge with the seats swapped: a NEW `invited` row
 * (fresh 7-day TTL, fresh CAS token), a NEW card message, and the source game
 * only gains `rematchId` so the finished card can offer "Play again → accepted".
 * It does NOT reset the old session in place — a finished game is a finished
 * record, and reusing its id would make every "what happened" question about
 * the previous result ambiguous.
 *
 * Only a terminal game can be rematched (`active → 409`): proposing a rematch
 * mid-game is how two people end up in two sessions at once. Either player may
 * propose; the OTHER must accept, which is the consent a challenge exists to
 * capture. Metered like a challenge (10/10min) because each one is a full
 * invite: message + push + rows.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "gameRematch", `user:${user.id}`);
  if (limited) return limited;

  const { id: rawId } = await ctx.params;
  const id = z.uuid().safeParse(rawId).data;
  if (!id) return badRequest("Invalid game id");

  const parsed = await readBody(req, gameRematchSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const outcome = await rematchGame(db, id, user.id, parsed.data.clientKey);
    if (!outcome.ok) {
      if (outcome.reason === "not-found") return notFound("Game");
      // The two blocked verdicts stay distinguishable for the same reason they
      // do in POST /api/chats and POST /api/games: one is actionable (unblock
      // to play), the other deliberately says nothing about the other side's
      // block list. A rematch is a fresh invite, so it is gated like one —
      // "Play again" is not a way around a block.
      if (outcome.reason === "blocked") {
        return NextResponse.json(
          { error: "You have blocked this person. Unblock them to start a game." },
          { status: 403 }
        );
      }
      if (outcome.reason === "blocked-by") {
        return NextResponse.json(
          { error: "This game can't be started right now." },
          { status: 403 }
        );
      }
      const message =
        outcome.reason === "unknown-kind"
          ? "This game is no longer available."
          : "A rematch can only be proposed once the game is finished.";
      return NextResponse.json({ error: message, code: "game-conflict" }, { status: 409 });
    }

    await announceMessage(db, {
      chatId: outcome.chatId,
      message: outcome.message,
      sender: {
        id: user.id,
        name: user.name ?? "",
        displayName: user.displayName ?? null,
        username: user.username ?? null,
      },
      content: null,
      previewOverride: `🎮 Rematch — ${kindLabel(outcome.view.kind)}`,
    });

    return NextResponse.json(
      {
        ok: true,
        chatId: outcome.chatId,
        game: outcome.view,
        message: outcome.message,
        existed: outcome.existed,
      },
      { status: outcome.existed ? 200 : 201 }
    );
  } catch (error) {
    logger.error("game rematch failed", error, { code: "game_rematch_failed" });
    return NextResponse.json({ error: "Failed to propose rematch" }, { status: 500 });
  }
}
