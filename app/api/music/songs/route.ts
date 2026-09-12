import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, gateTwoStep, readBody, readQuery, requireUser, unauthorized, forbidden } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import {
  createSong,
  searchSongs,
  verifyCatalogUpload,
} from "@/lib/music/catalog";

/**
 * GET  /api/music/songs?q=&limit= — search the catalog (every signed-in user).
 * POST /api/music/songs           — add a song (platform admins only).
 *
 * The POST body carries the upload RESULTS (keys/urls from /api/uploads), never
 * raw bytes — file upload and catalog write are separate, so the metadata
 * validation here cannot be bypassed by a clever multipart.
 */
export const dynamic = "force-dynamic";

const getQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().min(1).max(200),
  genre: z.string().trim().min(1).max(60).optional(),
  year: z.coerce.number().int().min(1900).max(2100).optional(),
  audioUrl: z.string().trim().min(1).max(2000),
  audioKey: z.string().trim().min(1).max(300).optional(),
  artworkUrl: z.string().trim().min(1).max(2000),
  artworkKey: z.string().trim().min(1).max(300).optional(),
  audioMime: z.string().trim().min(1).max(100).optional(),
  durationMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getQuerySchema);
  if (!parsed.ok) return parsed.response;

  const songs = await searchSongs(db, parsed.data.q ?? "", parsed.data.limit ?? 40);
  return NextResponse.json({ items: songs });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();

  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  // Uploaded files must be complete and sniff as the right kind — decided by
  // the upload pipeline's own byte-sniffing, not by what this request claims.
  // Same-origin static assets (audioUrl only, no key) skip this: they are the
  // demo catalog's boot path and are never client-supplied keys.
  const d = parsed.data;
  let audioMime = d.audioMime;
  if (d.audioKey) {
    const audio = await verifyCatalogUpload(db, d.audioKey, "audio");
    if (!audio.ok) return badRequest(audio.reason);
    audioMime = audio.mime;
  }
  if (d.artworkKey) {
    const art = await verifyCatalogUpload(db, d.artworkKey, "image");
    if (!art.ok) return badRequest(art.reason);
  }

  try {
    const song = await createSong(db, user.id, { ...d, audioMime });
    return NextResponse.json({ song }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error)?.message || "Couldn't add that song");
  }
}
