import { z } from "zod";
import { cleanLyricTitle, lyricMatchKey, type LyricsResult } from "./lyrics";

const recordSchema = z.object({ trackName: z.string(), artistName: z.string(), albumName: z.string().optional(), duration: z.number().optional(), syncedLyrics: z.string().max(200000).nullable().optional(), plainLyrics: z.string().max(200000).nullable().optional(), instrumental: z.boolean().optional() });
type Record = z.infer<typeof recordSchema>;
export type LyricQuery = { title: string; artist: string; album?: string; duration?: number };

/** Fixed upstream only; never follows user-provided URLs. Throws on provider failures. */
export async function lookupLyrics(query: LyricQuery, fetcher: typeof fetch = fetch): Promise<LyricsResult> {
  const { artist, album, duration } = query;
  const title = cleanLyricTitle(query.title);
  if (!title) throw new Error("Invalid title");
  const matches = (record: Record) => lyricMatchKey(cleanLyricTitle(record.trackName)) === lyricMatchKey(title) && lyricMatchKey(record.artistName) === lyricMatchKey(artist);
  const fetchJson = async (url: URL) => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "MatChat/1.0 (lyrics lookup)" }, cache: "no-store", redirect: "error" });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Lyrics provider unavailable");
    if (Number(response.headers.get("content-length") || 0) > 1_000_000 || !response.body) throw new Error("Invalid lyrics response");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1_000_000) { await reader.cancel(); throw new Error("Lyrics response too large"); }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    return JSON.parse(body) as unknown;
  };
  let found: Record | undefined;
  if (album && duration) {
    const url = new URL("https://lrclib.net/api/get");
    url.search = new URLSearchParams({ track_name: title, artist_name: artist, album_name: album, duration: String(Math.round(duration)) }).toString();
    const exact = recordSchema.safeParse(await fetchJson(url));
    if (exact.success && matches(exact.data) && (exact.data.syncedLyrics || exact.data.plainLyrics || exact.data.instrumental)) found = exact.data;
  }
  if (!found) {
    const url = new URL("https://lrclib.net/api/search");
    url.search = new URLSearchParams({ track_name: title, artist_name: artist }).toString();
    const search = await fetchJson(url);
    if (Array.isArray(search) && search.length <= 500) {
      const candidates = search.flatMap((row) => { const v = recordSchema.safeParse(row); return v.success && matches(v.data) ? [v.data] : []; });
      // Prefer the matching album and duration over an unrelated recording;
      // synchronized words are a tie-breaker, not an excuse for a wrong track.
      const score = (r: Record) => (album && r.albumName && lyricMatchKey(album) === lyricMatchKey(r.albumName) ? 4 : 0) + (duration && r.duration && Math.abs(duration - r.duration) <= 3 ? 2 : 0) + (r.syncedLyrics ? 1 : 0);
      found = candidates.sort((a, b) => score(b) - score(a))[0];
    }
  }
  return { syncedLyrics: found?.syncedLyrics || null, plainLyrics: found?.plainLyrics || null, instrumental: found?.instrumental ?? false };
}
