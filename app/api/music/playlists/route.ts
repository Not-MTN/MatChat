import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { catalogCounts, createPlaylist, listPlaylists } from "@/lib/music/catalog";

/**
 * GET  /api/music/playlists — every curated playlist, newest first.
 * POST /api/music/playlists — create one (admins only; AI uses the same table).
 */
export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).optional(),
  songIds: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  origin: z.enum(["manual", "ai"]).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const [playlists, counts] = await Promise.all([listPlaylists(db, 50), catalogCounts(db)]);
  return NextResponse.json({ items: playlists, counts });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await hasCapability(db, user.id, "music.playlists"))) return forbidden();

  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const playlist = await createPlaylist(db, user.id, parsed.data);
    return NextResponse.json({ playlist }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error)?.message || "Couldn't create that playlist");
  }
}
