import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { hydrateSuggestions, suggestSongs } from "@/lib/music/ai";
import { songToTrack } from "@/lib/music/catalog";

/**
 * GET /api/music/recommend — the "Made for you" shelf.
 *
 * Sourced ONLY from this deployment's own catalog, seeded by the caller's own
 * plays + likes (never another user's). When OPENAI_API_KEY is configured the
 * model ranks the candidates; otherwise a transparent same-artist/same-genre/
 * popularity score runs locally. Either way every item carries a reason string
 * and the response says which engine produced it.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicSearch", `user:${user.id}`);
  if (limited) return limited;

  const { items, mode } = await suggestSongs(db, user.id, 12);
  const hydrated = await hydrateSuggestions(db, items);

  return NextResponse.json({
    items: hydrated.map((s) => ({
      track: songToTrack(s.song),
      reason: s.reason,
      song: s.song,
    })),
    mode,
    live: true,
  });
}
