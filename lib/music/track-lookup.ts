/**
 * Find the real name — and the real cover — of a track whose own names are
 * missing or file residue.
 *
 * The catalog upload form only reaches for this when name-quality detection
 * (`lib/music/name-quality.ts`) says the file's own title/artist/album are
 * junk or absent, or when the file carries no embedded cover. Whatever
 * trustworthy bits exist — a real artist, a real title, an album, the measured
 * duration — become search anchors, and a candidate only counts when the
 * evidence agrees (duration within 3s, or a matching title when there is no
 * duration). When confidence fails, the answer is "ask the uploader", never a
 * guess.
 *
 * Names come from LRCLIB; cover art from the iTunes Search API — both fixed,
 * keyless upstreams (the legacy providers.ts iTunes adapter knows the same art
 * URL resizing trick). Fixed hosts only; never follow user-provided URLs.
 * Throws on provider failure (the route turns that into 503); returns null for
 * "nothing matched", which is not an error.
 */
import { z } from "zod";
import { cleanLyricTitle, lyricMatchKey } from "./lyrics";

const recordSchema = z.object({
  trackName: z.string().max(500),
  artistName: z.string().max(500),
  albumName: z.string().max(500).nullable().optional(),
  duration: z.number().finite().min(0).max(86400).optional(),
  /** LRC-format lyrics — captured ONLY when this row wins the confidence gate. */
  syncedLyrics: z.string().max(200_000).nullable().optional(),
});
type Candidate = z.infer<typeof recordSchema>;

export type TrackInfoQuery = {
  /** Only trustworthy (non-junk) names are ever passed in — see name-quality. */
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
};

export type TrackInfo = {
  title: string;
  artist: string;
  album: string;
  /** Synced lyrics of the verified match, when the provider has any. */
  syncedLyrics?: string | null;
};

/** Seconds of drift tolerated between the file's duration and a candidate. */
const DURATION_TOLERANCE_SEC = 3;
const MAX_RESPONSE_BYTES = 1_000_000;

async function fetchJson(url: URL, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "MatChat/1.0 (track metadata lookup)" },
    cache: "no-store",
    redirect: "error",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Track lookup provider unavailable");
  if (Number(response.headers.get("content-length") || 0) > MAX_RESPONSE_BYTES || !response.body) {
    throw new Error("Invalid lookup response");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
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
}

const titleKey = (v: string) => lyricMatchKey(cleanLyricTitle(v));

/**
 * Score candidates against the anchors and apply the confidence gate. Returns
 * the winner or null — the gate is what keeps "never guess" true: with a
 * duration the winner must match it; without one it must match the title.
 */
function pickConfident(candidates: Candidate[], q: TrackInfoQuery): Candidate | null {
  const title = (q.title ?? "").trim();
  const artist = (q.artist ?? "").trim();
  const album = (q.album ?? "").trim();
  const durationSec = q.durationMs && q.durationMs > 0 ? q.durationMs / 1000 : undefined;
  const score = (r: Candidate): number => {
    let s = 0;
    if (durationSec != null && r.duration != null && Math.abs(r.duration - durationSec) <= DURATION_TOLERANCE_SEC) s += 8;
    if (title && titleKey(r.trackName) === titleKey(title)) s += 2;
    if (artist && lyricMatchKey(r.artistName) === lyricMatchKey(artist)) s += 2;
    if (album && r.albumName && lyricMatchKey(r.albumName) === lyricMatchKey(album)) s += 1;
    return s;
  };
  const best = candidates.map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s)[0];
  if (!best) return null;
  if (durationSec != null) {
    const matchedDuration = best.r.duration != null && Math.abs(best.r.duration - durationSec) <= DURATION_TOLERANCE_SEC;
    if (!matchedDuration) return null;
  } else if (!title || titleKey(best.r.trackName) !== titleKey(title)) {
    return null;
  }
  return best.r;
}

export async function searchTrackInfo(query: TrackInfoQuery, fetcher: typeof fetch = fetch): Promise<TrackInfo | null> {
  const title = (query.title ?? "").trim();
  const artist = (query.artist ?? "").trim();
  const album = (query.album ?? "").trim();
  // An anchor is required: without a real name there is nothing to search by
  // (duration alone cannot be queried), so the caller must ask the uploader.
  if (!title && !artist && !album) return null;

  const search = async (params: URLSearchParams): Promise<Candidate[]> => {
    const url = new URL("https://lrclib.net/api/search");
    url.search = params.toString();
    const rows = await fetchJson(url, fetcher);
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
  const best = pickConfident(candidates, query);
  if (!best) return null;
  return {
    title: best.trackName.trim(),
    artist: best.artistName.trim(),
    album: (best.albumName ?? "").trim(),
    // Lyrics ride the same verified row — never lyrics of a different take.
    // Absent when the provider has none.
    ...(best.syncedLyrics?.trim() ? { syncedLyrics: best.syncedLyrics.trim() } : {}),
  };
}

/* ── cover art ──────────────────────────────────────────────────────────── */

const itunesResultSchema = z.object({
  trackName: z.string().max(500).optional(),
  artistName: z.string().max(500).optional(),
  collectionName: z.string().max(500).optional(),
  trackTimeMillis: z.number().finite().min(0).max(86_400_000).optional(),
  artworkUrl100: z.string().max(2000).optional(),
});

/** Apple serves 100x100bb by default; ask for 600x600bb (same trick as providers.ts). */
export function resizeItunesArt(url: string): string {
  return url.replace(/100x100bb/, "600x600bb").replace(/60x60bb/, "600x600bb");
}

/**
 * Find cover art for a (trusted) name set — same confidence rules as the name
 * search, on the iTunes Search API. Returns the 600x600 art URL, or null.
 */
export async function searchArtwork(query: TrackInfoQuery, fetcher: typeof fetch = fetch): Promise<string | null> {
  const title = (query.title ?? "").trim();
  const artist = (query.artist ?? "").trim();
  const album = (query.album ?? "").trim();
  if (!title && !artist && !album) return null;
  const params = new URLSearchParams({
    term: [title, artist, album].filter(Boolean).join(" "),
    entity: "song",
    limit: "25",
  });
  const url = new URL("https://itunes.apple.com/search");
  url.search = params.toString();
  const json = await fetchJson(url, fetcher);
  const rows = (json as { results?: unknown })?.results;
  if (!Array.isArray(rows) || rows.length > 100) return null;
  const candidates: Array<Candidate & { art: string }> = [];
  for (const row of rows) {
    const v = itunesResultSchema.safeParse(row);
    if (!v.success || !v.data.artworkUrl100 || !/^https:\/\//.test(v.data.artworkUrl100)) continue;
    candidates.push({
      trackName: v.data.trackName ?? "",
      artistName: v.data.artistName ?? "",
      albumName: v.data.collectionName ?? null,
      duration: v.data.trackTimeMillis != null ? v.data.trackTimeMillis / 1000 : undefined,
      art: v.data.artworkUrl100,
    });
  }
  const best = pickConfident(candidates, query) as (Candidate & { art: string }) | null;
  return best ? resizeItunesArt(best.art) : null;
}

export type ArtworkData = { mime: string; dataBase64: string };

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return null;
}

/**
 * Download cover-art bytes for the client to stage through the normal
 * verified-upload pipeline. Fixed CDN host (Apple's mzstatic — the only art
 * source this module ever produces), HTTPS only, no redirects, 2MB cap,
 * sniffed image type: never fetch whatever a URL claims to be.
 */
export async function fetchArtworkData(urlStr: string, fetcher: typeof fetch = fetch): Promise<ArtworkData | null> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".mzstatic.com")) return null;
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "MatChat/1.0 (cover art fetch)" },
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) return null;
  if (Number(response.headers.get("content-length") || 0) > 2_000_000 || !response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2_000_000) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  const mime = sniffImageMime(bytes);
  if (!mime) return null;
  return { mime, dataBase64: Buffer.from(bytes).toString("base64") };
}
