"use client";
import type { MusicTrack } from "@/lib/player";
import { cleanLyricTitle, type LyricsResult } from "./lyrics";

const PREFIX = "matchat:lyrics:v1:";
const TTL = 7 * 24 * 60 * 60 * 1000;
const pending = new Map<string, Promise<LyricsResult>>();
function keyFor(track: MusicTrack) {
  return PREFIX + JSON.stringify([cleanLyricTitle(track.title), track.artist, track.album ?? "", Math.round((track.durationMs ?? 0) / 1000)]);
}
function read(track: MusicTrack): LyricsResult | null {
  try {
    const item = JSON.parse(localStorage.getItem(keyFor(track)) || "null");
    if (!item || typeof item.at !== "number" || Date.now() - item.at > TTL || item.at > Date.now()) return null;
    const v = item.value;
    if (!v || !(typeof v.syncedLyrics === "string" || v.syncedLyrics === null) || !(typeof v.plainLyrics === "string" || v.plainLyrics === null) || typeof v.instrumental !== "boolean") return null;
    return v;
  } catch { return null; }
}
function store(track: MusicTrack, value: LyricsResult) {
  try {
    // Bound local storage even across a long listening history.
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k && k.startsWith(PREFIX));
    if (keys.length >= 100) {
      const oldest = keys.map((key) => {
        try { return { key, at: Number(JSON.parse(localStorage.getItem(key) || "null")?.at) || 0 }; } catch { return { key, at: 0 }; }
      }).sort((a, b) => a.at - b.at);
      for (const entry of oldest.slice(0, keys.length - 98)) localStorage.removeItem(entry.key);
    }
    localStorage.setItem(keyFor(track), JSON.stringify({ at: Date.now(), value }));
  } catch { /* private mode or quota: playback is unaffected */ }
}
export function loadLyrics(track: MusicTrack): Promise<LyricsResult> {
  const cached = read(track);
  if (cached) return Promise.resolve(cached);
  const key = keyFor(track);
  const existing = pending.get(key);
  if (existing) return existing;
  const params = new URLSearchParams({ title: track.title, artist: track.artist });
  if (track.album) params.set("album", track.album);
  if (track.durationMs && track.provider !== "itunes") params.set("duration", String(track.durationMs / 1000));
  const promise = fetch(`/api/music/lyrics?${params}`).then(async (response) => {
    if (!response.ok) throw new Error("Lyrics could not be loaded. Please try again.");
    const result = await response.json() as LyricsResult;
    store(track, result);
    return result;
  }).finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}
