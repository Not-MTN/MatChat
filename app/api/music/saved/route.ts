import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  gateTwoStep,
  readBody,
  readQuery,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { isSafeMediaUrl } from "@/lib/validation";
import {
  isTrackSaved,
  listSavedTracks,
  saveTrack,
  unsaveTrack,
} from "@/lib/music/queries";
import type { MusicTrack } from "@/lib/player";

/**
 * GET  /api/music/saved — list the caller's library
 * POST /api/music/saved — save (idempotent upsert)
 * DELETE /api/music/saved?provider=&trackId= — unsave
 *
 * Strictly scoped to the session user.
 */
export const dynamic = "force-dynamic";

const trackBodySchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().max(200).optional(),
  artworkUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "artworkUrl must be http(s)")
    .optional(),
  previewUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "previewUrl must be http(s)")
    .optional(),
  sourceUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "sourceUrl must be http(s)")
    .optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  license: z.string().trim().max(80).optional(),
  attribution: z.string().trim().max(120).optional(),
});

const deleteQuerySchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(64),
});

const getQuerySchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]).optional(),
  trackId: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getQuerySchema);
  if (!parsed.ok) return parsed.response;

  // Single-track membership check (for heart toggles).
  if (parsed.data.provider && parsed.data.trackId) {
    const saved = await isTrackSaved(db, user.id, parsed.data.provider, parsed.data.trackId);
    return NextResponse.json({ saved });
  }

  const items = await listSavedTracks(db, user.id, parsed.data.limit ?? 100);
  return NextResponse.json({ items });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicSavedOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, trackBodySchema);
  if (!parsed.ok) return parsed.response;

  const track: MusicTrack = {
    provider: parsed.data.provider,
    trackId: parsed.data.trackId,
    title: parsed.data.title,
    artist: parsed.data.artist,
    album: parsed.data.album,
    artworkUrl: parsed.data.artworkUrl,
    previewUrl: parsed.data.previewUrl,
    sourceUrl: parsed.data.sourceUrl,
    durationMs: parsed.data.durationMs,
    license: parsed.data.license,
    attribution: parsed.data.attribution,
  };

  const result = await saveTrack(db, user.id, track);
  return NextResponse.json(result, { status: result.created ? 201 : 200 });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicSavedOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, deleteQuerySchema);
  if (!parsed.ok) return parsed.response;

  const result = await unsaveTrack(db, user.id, parsed.data.provider, parsed.data.trackId);
  return NextResponse.json(result);
}
