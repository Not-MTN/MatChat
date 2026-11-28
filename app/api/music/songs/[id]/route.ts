import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { deleteSong, songById, updateSongMetadata, verifyCatalogUpload } from "@/lib/music/catalog";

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
  trackNumber: z.number().int().min(1).max(9999).nullable().optional(),
  /** Enrichment (analysis backfill, lyrics) — derived metadata, never media. */
  bpm: z.number().int().min(40).max(240).nullable().optional(),
  musicalKey: z.string().trim().max(16).nullable().optional(),
  syncedLyrics: z.string().max(24_000).nullable().optional(),
  waveformPeaks: z.array(z.number().min(0).max(1)).min(1).max(256).nullable().optional(),
  audioSha256: z.string().trim().regex(/^[0-9a-fA-F]{64}$/).nullable().optional(),
  /** Optional cover replacement — a COVER-fix from the scan tool, never raw
   * bytes: the pair must come through the upload pipeline and is re-verified
   * here exactly like at create. */
  artworkUrl: z.string().trim().min(1).max(2000).optional(),
  artworkKey: z.string().trim().min(1).max(300).optional(),
}).strict();

/** Curators may edit metadata; media stays verified — a replacement cover is
 * re-checked against the upload pipeline before it can reference anything. */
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
    const d = parsed.data;
    if (d.artworkKey || d.artworkUrl) {
      if (!d.artworkKey || !d.artworkUrl) return badRequest("A cover replacement needs both the URL and the verified upload key");
      const artRes = await verifyCatalogUpload(db, d.artworkKey, "image");
      if (!artRes.ok) return badRequest(artRes.reason);
    }
    const song = await updateSongMetadata(db, id, {
      title: d.title, artist: d.artist, album: d.album,
      genre: d.genre || null, year: d.year,
      ...(d.trackNumber !== undefined ? { trackNumber: d.trackNumber } : {}),
      ...(d.bpm !== undefined ? { bpm: d.bpm } : {}),
      ...(d.musicalKey !== undefined ? { musicalKey: d.musicalKey } : {}),
      ...(d.syncedLyrics !== undefined ? { syncedLyrics: d.syncedLyrics } : {}),
      ...(d.waveformPeaks !== undefined ? { waveformPeaks: d.waveformPeaks } : {}),
      ...(d.audioSha256 !== undefined ? { audioSha256: d.audioSha256 } : {}),
      ...(d.artworkUrl && d.artworkKey ? { artworkUrl: d.artworkUrl, artworkKey: d.artworkKey } : {}),
    });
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
