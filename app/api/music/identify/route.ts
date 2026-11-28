import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, unauthorized, gateTwoStep, readQuery, forbidden } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { hasCapability } from "@/lib/permissions";
import { isUsableName, looksLikeJunkName } from "@/lib/music/name-quality";
import { fetchArtworkData, searchArtwork, searchTrackInfo, type TrackInfoQuery } from "@/lib/music/track-lookup";

export const dynamic = "force-dynamic";

/**
 * GET /api/music/identify?title=&artist=&album=&durationMs=&art=1
 *
 * "What is this file actually?" — used by the catalog upload form when a
 * file's own names are missing or file residue, and (with `art=1`) when the
 * file carries no cover. Anchors must already be cleaned by the client
 * (lib/music/name-quality.ts) and are re-gated here: only trustworthy names
 * are worth an outbound search, and with nothing usable there is nothing to
 * search by at all (400 — the uploader must type one real name).
 *
 * Returns `{ match, artwork }`: match is null when nothing matched
 * confidently (never a guess); artwork (base64 bytes from iTunes' CDN) is
 * best-effort and nulls itself on any failure without touching the name flow.
 * 503 when the lookup provider itself failed, so the form can honestly say
 * "couldn't check online".
 */
const schema = z.object({
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
  album: z.string().trim().max(200).optional(),
  durationMs: z.coerce.number().finite().min(1).max(86_400_000).optional(),
  art: z.enum(["1"]).optional(),
});

/** Keep only the anchors that would make a search honest. */
function usableNameAnchors(title: string | undefined, artist: string | undefined, album: string | undefined): TrackInfoQuery | null {
  const t = title?.trim() || undefined;
  const a = artist?.trim() || undefined;
  const al = album?.trim() || undefined;
  const usable = {
    title: t && isUsableName(t) && !looksLikeJunkName(t) ? t : undefined,
    artist: a && isUsableName(a) && !looksLikeJunkName(a) ? a : undefined,
    album: al && isUsableName(al) && !looksLikeJunkName(al) ? al : undefined,
  };
  return usable.title || usable.artist || usable.album ? usable : null;
}

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  // Same gate as the catalog itself — this endpoint exists for the upload form.
  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();
  const limited = await enforceLimit(db, "musicIdentify", `user:${user.id}`);
  if (limited) return limited;
  const parsed = readQuery(req, schema);
  if (!parsed.ok) return parsed.response;
  const d = parsed.data;
  const anchors = usableNameAnchors(d.title, d.artist, d.album);
  if (!anchors) {
    return NextResponse.json(
      { error: "Nothing to search by — type at least one real name" },
      { status: 400 }
    );
  }
  const lookupQuery: TrackInfoQuery = {
    ...anchors,
    ...(d.durationMs ? { durationMs: d.durationMs } : {}),
  };
  try {
    const match = await searchTrackInfo(lookupQuery);
    let artwork: { mime: string; dataBase64: string } | null = null;
    if (d.art === "1") {
      try {
        // A verified match's names are the best art anchors; otherwise the
        // cleaned anchors stand. Art failure never fails the name flow.
        const artQuery: TrackInfoQuery = {
          ...(match ? { title: match.title, artist: match.artist, ...(match.album ? { album: match.album } : {}) } : anchors),
          ...(d.durationMs ? { durationMs: d.durationMs } : {}),
        };
        const artUrl = await searchArtwork(artQuery);
        if (artUrl) artwork = await fetchArtworkData(artUrl);
      } catch {
        artwork = null;
      }
    }
    // Synced lyrics of the same verified row (LRC text) — same no-guess rule:
    // no confident match, no lyrics.
    const lyrics = match?.syncedLyrics ?? null;
    return NextResponse.json({ match, artwork, lyrics }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Lookup service is temporarily unavailable" }, { status: 503 });
  }
}
