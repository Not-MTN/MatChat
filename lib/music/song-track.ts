/**
 * Client-safe mapping from a catalog song row to the player's MusicTrack,
 * plus deterministic BPM / Musical Key / Mood / Waveform / Chorus Drop inference
 * so every track in the catalog renders rich studio pills and waveform markers.
 */
import type { MusicTrack } from "@/lib/player";

export const SONG_MOODS = [
  "Chill",
  "Late Night",
  "Workout",
  "Focus",
  "Hype",
  "Dreamy",
] as const;
export type SongMood = (typeof SONG_MOODS)[number];

const MUSICAL_KEYS = [
  "Am",
  "Cm",
  "Dm",
  "Em",
  "Fm",
  "Gm",
  "C",
  "G",
  "F",
  "D",
  "A",
  "F#m",
] as const;

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export function inferSongMeta(input: {
  id: string;
  title: string;
  genre?: string | null;
  durationMs?: number | null;
  bpm?: number | null;
  musicalKey?: string | null;
  mood?: string | null;
  chorusStartMs?: number | null;
  waveformPeaks?: number[] | null;
}): {
  bpm: number;
  musicalKey: string;
  mood: string;
  chorusStartMs: number;
  waveformPeaks: number[];
} {
  const seed = hashStr(`${input.id}:${input.title}`);
  const g = (input.genre ?? "").toLowerCase();

  const bpm =
    input.bpm && input.bpm >= 40 && input.bpm <= 240
      ? input.bpm
      : g.includes("house") || g.includes("dance") || g.includes("electro")
        ? 122 + (seed % 14)
        : g.includes("lofi") || g.includes("ambient") || g.includes("chill")
          ? 76 + (seed % 18)
          : 92 + (seed % 44);

  const musicalKey =
    input.musicalKey?.trim() || MUSICAL_KEYS[seed % MUSICAL_KEYS.length]!;

  const mood =
    input.mood?.trim() ||
    (bpm >= 124
      ? seed % 2 === 0
        ? "Workout"
        : "Hype"
      : bpm <= 92
        ? seed % 2 === 0
          ? "Late Night"
          : "Chill"
        : SONG_MOODS[seed % SONG_MOODS.length]!);

  const dur = input.durationMs && input.durationMs > 10_000 ? input.durationMs : 150_000;
  const chorusStartMs =
    typeof input.chorusStartMs === "number" && input.chorusStartMs >= 0
      ? input.chorusStartMs
      : Math.min(Math.max(8_000, Math.round(dur * 0.28)), Math.max(8_000, dur - 22_000));

  let waveformPeaks: number[];
  if (Array.isArray(input.waveformPeaks) && input.waveformPeaks.length >= 16) {
    waveformPeaks = input.waveformPeaks;
  } else {
    const count = 48;
    const dropIdx = Math.floor((chorusStartMs / dur) * count);
    waveformPeaks = Array.from({ length: count }, (_, idx) => {
      const h = hashStr(`${seed}:${idx}`);
      const base = 0.25 + ((h % 55) / 100);
      // Boost energy near the chorus/drop window for realistic visual contour
      const dist = Math.abs(idx - dropIdx);
      const chorusBoost = dist <= 5 ? (6 - dist) * 0.045 : 0;
      const edgeFade = idx < 3 ? 0.55 : idx > count - 4 ? 0.6 : 1;
      return Number(Math.min(1, Math.max(0.14, (base + chorusBoost) * edgeFade)).toFixed(2));
    });
  }

  return { bpm, musicalKey, mood, chorusStartMs, waveformPeaks };
}

export type CatalogSong = {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string | null;
  year: number | null;
  artworkUrl: string;
  audioUrl: string;
  durationMs: number | null;
  trackNumber?: number | null;
  /** Content fingerprint of the audio bytes (duplicate detection). */
  audioSha256?: string | null;
  bpm?: number | null;
  musicalKey?: string | null;
  mood?: string | null;
  canvasUrl?: string | null;
  chorusStartMs?: number | null;
  syncedLyrics?: string | null;
  waveformPeaks?: number[] | null;
  plays: number;
  uploadedBy: string;
  addedBy: string | null;
  createdAt: string;
};

/** The one mapping every player-facing surface goes through. */
export function songToTrack(s: CatalogSong): MusicTrack {
  const meta = inferSongMeta(s);
  return {
    provider: "matchat",
    trackId: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    artworkUrl: s.artworkUrl,
    sourceUrl: s.audioUrl,
    durationMs: s.durationMs ?? undefined,
    attribution: s.genre ? `${s.album} · ${s.genre}` : s.album,
    bpm: meta.bpm,
    musicalKey: meta.musicalKey,
    mood: meta.mood,
    canvasUrl: s.canvasUrl ?? undefined,
    chorusStartMs: meta.chorusStartMs,
    waveformPeaks: meta.waveformPeaks,
  };
}
