import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { deleteSong, songById, updateSongMetadata } from "@/lib/music/catalog";

/**
 * DELETE /api/music/songs/:id — remove a song from the catalog (admins only).
 * Playlist membership and saved/liked rows referencing the song die by cascade.
 * The stored object is deliberately left in place (the same conservative choice
 * the attachment path makes) — deleting bytes is irreversible and a mis-click
 * should not destroy a master file.
 */
export const dynamic = "force-dynamic";

const metadataSchema = z.object({
  title: z.string().trim().min(1).max(200), artist: z.string().trim().min(1).max(200),
  album: z.string().trim().min(1).max(200), genre: z.string().trim().max(60).nullable(),
  year: z.number().int().min(1900).max(2100).nullable(),
}).strict();

/** Curators may edit metadata, but never replace the verified media via this route. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();
  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, metadataSchema);
  if (!parsed.ok) return parsed.response;
  const { id } = await ctx.params;
  try {
    const song = await updateSongMetadata(db, id, { ...parsed.data, genre: parsed.data.genre || null });
    if (!song) return badRequest("That song is not in the catalog");
    return NextResponse.json({ song });
  } catch (err) {
    return badRequest((err as Error).message || "Could not update song");
  }
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();

  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  const song = await songById(db, id);
  if (!song) return badRequest("That song is not in the catalog");

  const removed = await deleteSong(db, id);
  return NextResponse.json({ removed });
}
