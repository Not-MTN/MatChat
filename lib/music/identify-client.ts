/** Client-side caller for GET /api/music/identify (catalog upload auto-detect). */

export type IdentifyMatch = { title: string; artist: string; album: string };
export type IdentifyQuery = { title?: string; artist?: string; album?: string; durationMs?: number };

/**
 * Returns the confident match, or null when the search found nothing.
 * Throws when the lookup service itself is unavailable — callers show that
 * state differently from "no match" ("couldn't check online" vs "not found").
 */
export async function identifyTrack(query: IdentifyQuery, signal?: AbortSignal): Promise<IdentifyMatch | null> {
  const params = new URLSearchParams();
  if (query.title) params.set("title", query.title);
  if (query.artist) params.set("artist", query.artist);
  if (query.album) params.set("album", query.album);
  if (query.durationMs) params.set("durationMs", String(Math.round(query.durationMs)));
  if (!["title", "artist", "album"].some((k) => params.has(k))) return null;
  const res = await fetch(`/api/music/identify?${params.toString()}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Lookup unavailable");
  const data = (await res.json()) as { match?: IdentifyMatch | null };
  return data.match ?? null;
}
