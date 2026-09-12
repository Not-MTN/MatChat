import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, readBody, readQuery, requireUser, unauthorized } from "@/lib/api";
import { isSafeMediaUrl } from "@/lib/validation";
import { listPlayHistory, recordPlay } from "@/lib/music/queries";
import { incrementSongPlay } from "@/lib/music/catalog";
import { userSettings } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { MusicTrack } from "@/lib/player";

/**
 * GET  /api/music/history — recently played (index-backed)
 * POST /api/music/history — record one play
 *
 * POST no-ops when the caller's historyEnabled pref is off (default on). The
 * client is expected to send at most once per ≥30 s of listening or on track
 * end — never per tick. Enforced softly here via rate limit; the honest client
 * is the primary throttle.
 */
export const dynamic = "force-dynamic";

const getQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const playBodySchema = z.object({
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

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getQuerySchema);
  if (!parsed.ok) return parsed.response;

  const items = await listPlayHistory(db, user.id, parsed.data.limit ?? 50);
  return NextResponse.json({ items });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicHistory", `user:${user.id}`);
  if (limited) return limited;

  // historyEnabled lives in the existing prefs JSON blob. Default on.
  const [settings] = await db
    .select({ prefs: userSettings.prefs })
    .from(userSettings)
    .where(eq(userSettings.userId, user.id))
    .limit(1);
  let historyEnabled = true;
  if (settings?.prefs) {
    try {
      const prefs = JSON.parse(settings.prefs) as { historyEnabled?: unknown };
      if (prefs.historyEnabled === false) historyEnabled = false;
    } catch {
      /* ignore malformed prefs — default on */
    }
  }
  if (!historyEnabled) {
    return NextResponse.json({ recorded: false, reason: "history-disabled" });
  }

  const parsed = await readBody(req, playBodySchema);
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

  const result = await recordPlay(db, user.id, track);

  // Catalog songs count their plays — this feeds "smart" ranking and the
  // popularity tiebreaks in AI mixes. Best-effort: a failed counter must never
  // fail the history write.
  if (track.provider === "matchat") {
    try {
      await incrementSongPlay(db, track.trackId);
    } catch {
      /* popularity is approximate by design */
    }
  }

  return NextResponse.json({ recorded: true, id: result.id }, { status: 201 });
}
