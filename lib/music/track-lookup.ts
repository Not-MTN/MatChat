/**
 * Find the real name of a track whose own names are missing or file residue.
 *
 * The catalog upload form only reaches for this when name-quality detection
 * (`lib/music/name-quality.ts`) says the file's own title/artist/album are
 * junk or absent. Whatever trustworthy bits exist — a real artist, a real
 * title, an album, the measured duration — become search anchors, and a
 * candidate only counts when the evidence agrees (duration within 3s, or a
 * matching title when there is no duration). When confidence fails, the
 * answer is "ask the uploader", never a guess.
 *
 * Source is LRCLIB — the same fixed, keyless upstream the lyrics lookup uses.
 * Fixed host only; never follows user-provided URLs. Throws on provider
 * failure (the route turns that into 503); returns null for "nothing
 * matched", which is not an error.
 */
import { z } from "zod";
import { cleanLyricTitle, lyricMatchKey } from "./lyrics";

const recordSchema = z.object({
  trackName: z.string().max(500),
  artistName: z.string().max(500),
  albumName: z.string().max(500).nullable().optional(),
  duration: z.number().finite().min(0).max(86400).optional(),
});
type Candidate = z.infer<typeof recordSchema>;

export type TrackInfoQuery = {
  /** Only trustworthy (non-junk) names are ever passed in — see name-quality. */
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
};

export type TrackInfo = { title: string; artist: string; album: string };

/** Seconds of drift tolerated between the file's duration and a candidate. */
const DURATION_TOLERANCE_SEC = 3;

export async function searchTrackInfo(query: TrackInfoQuery, fetcher: typeof fetch = fetch): Promise<TrackInfo | null> {
  const title = (query.title ?? "").trim();
  const artist = (query.artist ?? "").trim();
  const album = (query.album ?? "").trim();
  const durationSec = query.durationMs && query.durationMs > 0 ? query.durationMs / 1000 : undefined;
  // An anchor is required: without a real name there is nothing to search by
  // (duration alone cannot be queried), so the caller must ask the uploader.
  if (!title && !artist && !album) return null;

  const fetchJson = async (url: URL) => {
    const response = await fetcher(url, {
      signal: AbortSignal.timeout(6000),
      headers: { "User-Agent": "MatChat/1.0 (track metadata lookup)" },
      cache: "no-store",
      redirect: "error",
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Track lookup provider unavailable");
    if (Number(response.headers.get("content-length") || 0) > 1_000_000 || !response.body) throw new Error("Invalid lookup response");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1_000_000) {
          await reader.cancel();
          throw new Error("Lookup response too large");
        }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(body) as unknown;
  };

  const search = async (params: URLSearchParams): Promise<Candidate[]> => {
    const url = new URL("https://lrclib.net/api/search");
    url.search = params.toString();
    const rows = await fetchJson(url);
    if (!Array.isArray(rows) || rows.length > 500) return [];
    return rows.flatMap((row) => {
      const v = recordSchema.safeParse(row);
      return v.success && v.data.trackName.trim() && v.data.artistName.trim() ? [v.data] : [];
    });
  };

  const params = new URLSearchParams();
  if (title) params.set("track_name", title);
  if (artist) params.set("artist_name", artist);
  if (album) params.set("album_name", album);
  let candidates = await search(params);
  if (!candidates.length) {
    // Fielded search can be strict about fragments — a free-text pass is the
    // recall fallback (same two-step shape as the lyrics lookup).
    candidates = await search(new URLSearchParams({ q: [title, artist, album].filter(Boolean).join(" ") }));
  }
  if (!candidates.length) return null;

  const titleKey = (v: string) => lyricMatchKey(cleanLyricTitle(v));
  const score = (r: Candidate): number => {
    let s = 0;
    if (durationSec != null && r.duration != null && Math.abs(r.duration - durationSec) <= DURATION_TOLERANCE_SEC) s += 8;
    if (title && titleKey(r.trackName) === titleKey(title)) s += 2;
    if (artist && lyricMatchKey(r.artistName) === lyricMatchKey(artist)) s += 2;
    if (album && r.albumName && lyricMatchKey(r.albumName) === lyricMatchKey(album)) s += 1;
    return s;
  };
  const best = candidates
    .map((r) => ({ r, s: score(r) }))
    .sort((a, b) => b.s - a.s)[0];
  if (!best) return null;

  // Confidence gates — a candidate must be corroborated by what we measured:
  // with a duration, the winner has to match it; without one, the winner has to
  // match the title anchor (so only artist/album get filled from a known title).
  if (durationSec != null) {
    const matchedDuration = best.r.duration != null && Math.abs(best.r.duration - durationSec) <= DURATION_TOLERANCE_SEC;
    if (!matchedDuration) return null;
  } else if (!title || titleKey(best.r.trackName) !== titleKey(title)) {
    return null;
  }

  return {
    title: best.r.trackName.trim(),
    artist: best.r.artistName.trim(),
    album: (best.r.albumName ?? "").trim(),
  };
}
