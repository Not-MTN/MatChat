import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, readBody, badRequest, notFound } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { applyGameMove } from "@/lib/games/queries";

/**
 * Play a move: POST /api/games/[id]/move — the body IS the raw move descriptor
 * (for tic-tac-toe `{ "cell": 4 }`). The route deliberately has no move schema
 * of its own: "what counts as a move" is kind knowledge, and the engine that
 * has to apply it owns the validation (`moveSchema`), so there is exactly one
 * source of truth. `z.unknown()` at the HTTP layer still enforces valid JSON
 * under the 1 MB body cap.
 *
 * The verdict model:
 * - 400 — the engine refused the move (not your turn is engine-verdicted too;
 *   the server double-checks seat before the engine ever sees it). The optional
 *   `reason` gives the client a machine-readable cause (illegal / not-your-turn).
 * - 409 `game-conflict` — the CAS lost: someone moved first, or a retry landed
 *   after the original. The client's job is a refetch, and the frame that
 *   follows makes that automatic; the response says so explicitly because a
 *   409 with no instruction is how clients grow retry storms.
 * - 404 — not a session of yours (same existence-equality as every read here).
 *
 * Rate-limited per user (60/min ≈ 4x a human blitz peak) because this is the
 * write that multiplies under load, and the limit is what keeps a scripted
 * flood from buying itself priority on someone else's compute budget.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "gameMove", `user:${user.id}`);
  if (limited) return limited;

  const { id: rawId } = await ctx.params;
  const id = z.uuid().safeParse(rawId).data;
  if (!id) return badRequest("Invalid game id");

  // The engine's own schema is the move validation — see the doc above.
  const parsed = await readBody(req, z.unknown());
  if (!parsed.ok) return parsed.response;

  try {
    const outcome = await applyGameMove(db, id, user.id, parsed.data);
    if (!outcome.ok) {
      if (outcome.reason === "not-found") return notFound("Game");
      if (outcome.reason === "invalid-move") {
        return NextResponse.json(
          { error: outcome.detail ?? "That move is not legal here.", reason: "illegal-move" },
          { status: 400 }
        );
      }
      return NextResponse.json(
        {
          error: "The game has moved on — refetching the latest position.",
          code: "game-conflict",
          gameId: id,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: true, game: outcome.view });
  } catch (error) {
    logger.error("game move failed", error, { code: "game_move_failed" });
    return NextResponse.json({ error: "Failed to play move" }, { status: 500 });
  }
}
