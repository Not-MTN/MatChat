import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, gateTwoStep, readBody, readQuery, requireUser, unauthorized, forbidden } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import {
  createSong,
  searchSongs,
  searchSongsPage,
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
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  paged: z.enum(["1"]).optional(),
  sort: z.enum(["recent", "title", "artist", "album"]).optional(),
  genre: z.string().trim().max(60).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().min(1).max(200),
  genre: z.string().trim().min(1).max(60).optional(),
  year: z.coerce.number().int().min(1900).max(2100).optional(),
  trackNumber: z.coerce.number().int().min(1).max(9999).optional(),
  audioUrl: z.string().trim().min(1).max(2000),
  audioKey: z.string().trim().min(1).max(300).optional(),
  audioSha256: z.string().trim().regex(/^[0-9a-fA-F]{64}$/).optional(),
  artworkUrl: z.string().trim().min(1).max(2000),
  artworkKey: z.string().trim().min(1).max(300).optional(),
  audioMime: z.string().trim().min(1).max(100).optional(),
  durationMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
  bpm: z.coerce.number().int().min(40).max(240).optional(),
  musicalKey: z.string().trim().max(16).optional(),
  mood: z.string().trim().max(40).optional(),
  canvasUrl: z.string().trim().max(2000).optional(),
  chorusStartMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
  syncedLyrics: z.string().max(24_000).optional(),
  waveformPeaks: z.array(z.number().min(0).max(1)).min(1).max(256).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getQuerySchema);
  if (!parsed.ok) return parsed.response;

  if (parsed.data.paged) {
    try {
      const page = await searchSongsPage(db, { q: parsed.data.q ?? "", genre: parsed.data.genre ?? "", sort: parsed.data.sort ?? "recent", cursor: parsed.data.cursor, limit: parsed.data.limit });
      return NextResponse.json(page);
    } catch (error) {
      if (error instanceof Error && error.message === "Invalid catalog cursor") return badRequest(error.message);
      throw error;
    }
  }
  const songs = await searchSongs(db, parsed.data.q ?? "", parsed.data.limit ?? 200);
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
  // Verify both uploads in parallel — the two checks are independent DB lookups;
  // running them together cuts ~50% off the catalog write path for the common case.
  const d = parsed.data;
  let audioMime = d.audioMime;
  if (d.audioKey || d.artworkKey) {
    const tasks: Promise<{ ok: true; mime: string } | { ok: false; reason: string } | null>[] = [];
    tasks.push(d.audioKey ? verifyCatalogUpload(db, d.audioKey, "audio") : Promise.resolve(null));
    tasks.push(d.artworkKey ? verifyCatalogUpload(db, d.artworkKey, "image") : Promise.resolve(null));
    const [audioRes, artRes] = await Promise.all(tasks);
    if (audioRes && !audioRes.ok) return badRequest(audioRes.reason);
    if (artRes && !artRes.ok) return badRequest(artRes.reason);
    if (audioRes && audioRes.ok) audioMime = audioRes.mime;
  }

  try {
    const song = await createSong(db, user.id, { ...d, audioMime });
    return NextResponse.json({ song }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error)?.message || "Couldn't add that song");
  }
}
