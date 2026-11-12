/**
 * Data-layer for the two music tables.
 *
 * Every read is strictly WHERE user_id = <session user>. The history prune lives
 * in lib/jobs.ts (cleanup job), never on the request path.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { musicPlayHistory, musicSavedTracks, musicSongs } from "@/db/schema";
import {
  snapshotToTrack,
  trackToSnapshot,
  type MusicSnapshot,
} from "@/lib/music/providers";
import { rowToSong } from "@/lib/music/catalog";
import { songToTrack } from "@/lib/music/song-track";
import type { MusicProvider, MusicTrack } from "@/lib/player";

const HISTORY_KEEP = 500;

export type SavedRow = {
  id: string;
  provider: MusicProvider;
  trackId: string;
  track: MusicTrack;
  createdAt: string;
};

export type HistoryRow = {
  id: string;
  provider: MusicProvider;
  trackId: string;
  track: MusicTrack;
  playedAt: string;
};

function asProvider(p: string): MusicProvider {
  if (p === "itunes" || p === "archive" || p === "jamendo" || p === "matchat") return p;
  return "itunes";
}

function rowTrack(provider: string, trackId: string, snapshot: unknown): MusicTrack {
  const snap = (snapshot && typeof snapshot === "object" ? snapshot : {}) as MusicSnapshot;
  return snapshotToTrack(asProvider(provider), trackId, {
    title: typeof snap.title === "string" ? snap.title : "Unknown title",
    artist: typeof snap.artist === "string" ? snap.artist : "Unknown artist",
    album: typeof snap.album === "string" ? snap.album : undefined,
    artworkUrl: typeof snap.artworkUrl === "string" ? snap.artworkUrl : undefined,
    previewUrl: typeof snap.previewUrl === "string" ? snap.previewUrl : undefined,
    durationMs: typeof snap.durationMs === "number" ? snap.durationMs : undefined,
    sourceUrl: typeof snap.sourceUrl === "string" ? snap.sourceUrl : undefined,
    license: typeof snap.license === "string" ? snap.license : undefined,
    attribution: typeof snap.attribution === "string" ? snap.attribution : undefined,
  });
}

/** Rehydrate catalog entries from the authoritative table, not client snapshots.
 * Snapshots deliberately strip relative URLs; a deleted song stays unplayable. */
async function catalogTracks(db: Db, rows: { provider: string; trackId: string }[]) {
  const ids = [...new Set(rows.filter((r) => r.provider === "matchat" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.trackId)).map((r) => r.trackId))];
  if (!ids.length) return new Map<string, MusicTrack>();
  const songs = await db.select().from(musicSongs).where(inArray(musicSongs.id, ids));
  return new Map(songs.map((song) => [song.id, songToTrack(rowToSong(song))]));
}

/** List the caller's saved tracks, newest first. */
export async function listSavedTracks(db: Db, userId: string, limit = 100): Promise<SavedRow[]> {
  const rows = await db
    .select()
    .from(musicSavedTracks)
    .where(eq(musicSavedTracks.userId, userId))
    .orderBy(desc(musicSavedTracks.createdAt))
    .limit(Math.min(200, Math.max(1, limit)));
  const catalog = await catalogTracks(db, rows);
  return rows.map((r) => ({
    id: r.id,
    provider: asProvider(r.provider),
    trackId: r.trackId,
    track: r.provider === "matchat"
      ? catalog.get(r.trackId) ?? { ...rowTrack(r.provider, r.trackId, r.snapshot), sourceUrl: undefined, previewUrl: undefined }
      : rowTrack(r.provider, r.trackId, r.snapshot),
    createdAt: r.createdAt.toISOString(),
  }));
}

/**
 * Idempotent save toggle: insert-on-conflict. Returns whether the row is now
 * saved (true) after the call — always true for a successful upsert.
 */
export async function saveTrack(
  db: Db,
  userId: string,
  track: MusicTrack
): Promise<{ saved: true; id: string; created: boolean }> {
  const snapshot = trackToSnapshot(track);
  const existing = await db
    .select({ id: musicSavedTracks.id })
    .from(musicSavedTracks)
    .where(
      and(
        eq(musicSavedTracks.userId, userId),
        eq(musicSavedTracks.provider, track.provider),
        eq(musicSavedTracks.trackId, track.trackId)
      )
    )
    .limit(1);
  if (existing[0]) {
    // Refresh the snapshot so art/title stay current, without changing created_at.
    await db
      .update(musicSavedTracks)
      .set({ snapshot })
      .where(eq(musicSavedTracks.id, existing[0].id));
    return { saved: true, id: existing[0].id, created: false };
  }
  const inserted = await db
    .insert(musicSavedTracks)
    .values({
      userId,
      provider: track.provider,
      trackId: track.trackId,
      snapshot,
    })
    .returning({ id: musicSavedTracks.id });
  return { saved: true, id: inserted[0]!.id, created: true };
}

/** Remove a saved track. Idempotent — missing row is success. */
export async function unsaveTrack(
  db: Db,
  userId: string,
  provider: string,
  trackId: string
): Promise<{ removed: boolean }> {
  const deleted = await db
    .delete(musicSavedTracks)
    .where(
      and(
        eq(musicSavedTracks.userId, userId),
        eq(musicSavedTracks.provider, provider),
        eq(musicSavedTracks.trackId, trackId)
      )
    )
    .returning({ id: musicSavedTracks.id });
  return { removed: deleted.length > 0 };
}

/** Is this (provider, trackId) in the caller's library? */
export async function isTrackSaved(
  db: Db,
  userId: string,
  provider: string,
  trackId: string
): Promise<boolean> {
  const rows = await db
    .select({ id: musicSavedTracks.id })
    .from(musicSavedTracks)
    .where(
      and(
        eq(musicSavedTracks.userId, userId),
        eq(musicSavedTracks.provider, provider),
        eq(musicSavedTracks.trackId, trackId)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** List recently played, newest first. Index-backed. */
export async function listPlayHistory(
  db: Db,
  userId: string,
  limit = 50
): Promise<HistoryRow[]> {
  const rows = await db
    .select()
    .from(musicPlayHistory)
    .where(eq(musicPlayHistory.userId, userId))
    .orderBy(desc(musicPlayHistory.playedAt))
    .limit(Math.min(HISTORY_KEEP, Math.max(1, limit)));
  const catalog = await catalogTracks(db, rows);
  return rows.map((r) => ({
    id: r.id,
    provider: asProvider(r.provider),
    trackId: r.trackId,
    track: r.provider === "matchat"
      ? catalog.get(r.trackId) ?? { ...rowTrack(r.provider, r.trackId, r.snapshot), sourceUrl: undefined, previewUrl: undefined }
      : rowTrack(r.provider, r.trackId, r.snapshot),
    playedAt: r.playedAt.toISOString(),
  }));
}

/** Record one play. Insert-only; prune happens in the cleanup job. */
export async function recordPlay(
  db: Db,
  userId: string,
  track: MusicTrack
): Promise<{ id: string }> {
  const inserted = await db
    .insert(musicPlayHistory)
    .values({
      userId,
      provider: track.provider,
      trackId: track.trackId,
      snapshot: trackToSnapshot(track),
    })
    .returning({ id: musicPlayHistory.id });
  return { id: inserted[0]!.id };
}

/**
 * Keep the newest HISTORY_KEEP rows per user. Called from the cleanup job —
 * never from a request handler. Returns how many rows were deleted.
 *
 * Strategy: for each user who has more than KEEP rows, delete everything older
 * than their KEEP-th newest played_at. Done in SQL so a large table does not
 * get pulled into memory.
 */
export async function prunePlayHistory(db: Db): Promise<number> {
  // Postgres: delete rows whose row_number() over (partition by user_id order by
  // played_at desc) is > KEEP. Works on PGlite too (window functions).
  const result = await db.execute(sql`
    DELETE FROM music_play_history
    WHERE id IN (
      SELECT id FROM (
        SELECT id,
               row_number() OVER (PARTITION BY user_id ORDER BY played_at DESC) AS rn
        FROM music_play_history
      ) ranked
      WHERE rn > ${HISTORY_KEEP}
    )
  `);
  // drizzle/pg and pglite disagree on the shape of execute()'s return; be liberal.
  const anyResult = result as unknown as { rowCount?: number; count?: number } | unknown[];
  if (Array.isArray(anyResult)) return anyResult.length;
  if (typeof anyResult?.rowCount === "number") return anyResult.rowCount;
  if (typeof anyResult?.count === "number") return anyResult.count;
  return 0;
}
