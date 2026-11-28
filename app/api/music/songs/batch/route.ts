import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, gateTwoStep, readBody, requireUser, unauthorized, forbidden } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { createSong, verifyCatalogUpload } from "@/lib/music/catalog";

export const dynamic = "force-dynamic";

const songSchema = z.object({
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
  syncedLyrics: z.string().max(24_000).optional(),
  waveformPeaks: z.array(z.number().min(0).max(1)).min(1).max(256).optional(),
});

const batchSchema = z.object({
  songs: z.array(songSchema).min(1).max(50),
});

/**
 * POST /api/music/songs/batch — create many songs in one admin op.
 * Faster than N individual POSTs: one capability check, one rate-limit hit,
 * parallel verification of all upload keys, and parallel inserts.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();

  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, batchSchema);
  if (!parsed.ok) return parsed.response;

  const inputs = parsed.data.songs;

  // Collect all unique keys to verify — dedupe so shared cover art is checked once.
  const audioKeys = Array.from(new Set(inputs.map((s) => s.audioKey).filter(Boolean) as string[]));
  const artKeys = Array.from(new Set(inputs.map((s) => s.artworkKey).filter(Boolean) as string[]));

  // Verify all in parallel.
  const verifyTasks: Promise<{ key: string; res: { ok: true; mime: string } | { ok: false; reason: string } }>[] = [];
  for (const k of audioKeys) {
    verifyTasks.push(
      verifyCatalogUpload(db, k, "audio").then((res) => ({ key: k, res }))
    );
  }
  for (const k of artKeys) {
    verifyTasks.push(
      verifyCatalogUpload(db, k, "image").then((res) => ({ key: k, res }))
    );
  }
  const results = await Promise.all(verifyTasks);
  const byKey = new Map<string, { ok: true; mime: string } | { ok: false; reason: string }>();
  for (const { key, res } of results) byKey.set(key, res);

  for (const r of results) {
    if (!r.res.ok) return badRequest(`File ${r.key}: ${r.res.reason}`);
  }

  // Build final inputs with resolved mime.
  const finalInputs = inputs.map((s) => {
    let mime = s.audioMime;
    if (s.audioKey) {
      const v = byKey.get(s.audioKey);
      if (v && v.ok) mime = v.mime;
    }
    return { ...s, audioMime: mime };
  });

  // Insert in parallel with limited concurrency to avoid DB overload.
  const CONCURRENCY = 5;
  const created: Awaited<ReturnType<typeof createSong>>[] = [];
  const errors: { index: number; error: string }[] = [];

  for (let i = 0; i < finalInputs.length; i += CONCURRENCY) {
    const chunk = finalInputs.slice(i, i + CONCURRENCY);
    const chunkResults = await Promise.all(
      chunk.map(async (input, idx) => {
        try {
          const song = await createSong(db, user.id, input);
          return { ok: true as const, song, idx: i + idx };
        } catch (e) {
          return { ok: false as const, error: (e as Error).message, idx: i + idx };
        }
      })
    );
    for (const r of chunkResults) {
      if (r.ok) created.push(r.song);
      else errors.push({ index: r.idx, error: r.error });
    }
  }

  if (errors.length > 0 && created.length === 0) {
    return badRequest(errors[0]!.error);
  }

  return NextResponse.json({ songs: created, errors }, { status: 201 });
}
