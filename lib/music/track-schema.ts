import { z } from "zod";
import type { MusicProvider, MusicTrack } from "@/lib/player";

export type { MusicProvider, MusicTrack };

function isSafeTrackUrl(raw: string): boolean {
  if (!raw) return true;
  if (raw.startsWith("/") && !raw.startsWith("//")) return true;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export const musicTrackRefSchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(64),
});

export const musicTrackSchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().min(1).max(300),
  album: z.string().trim().max(300).optional(),
  artworkUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(isSafeTrackUrl, "Unsafe artwork URL")
    .optional(),
  previewUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(isSafeTrackUrl, "Unsafe preview URL")
    .optional(),
  sourceUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(isSafeTrackUrl, "Unsafe source URL")
    .optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  license: z.string().trim().max(200).optional(),
  attribution: z.string().trim().max(300).optional(),
  bpm: z.number().int().min(40).max(240).optional(),
  musicalKey: z.string().trim().max(16).optional(),
  mood: z.string().trim().max(40).optional(),
  canvasUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(isSafeTrackUrl, "Unsafe canvas URL")
    .optional(),
  chorusStartMs: z.number().int().min(0).max(86_400_000).optional(),
});
