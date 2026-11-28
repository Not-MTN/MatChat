/**
 * Data layer for the admin-curated song catalog and playlists.
 *
 * Design rules this file enforces for every caller:
 *   • REQUIRED metadata is required here, not just in the route — a song row
 *     without title/artist/album/cover cannot exist.
 *   • Every song maps to the SAME MusicTrack shape the player already speaks
 *     (provider "matchat", trackId = song id), so likes, history, the queue and
 *     chat shares keep working unchanged.
 *   • Playlist membership writes serialize in the database; integer positions
 *     define order and the unique (playlist, song) index prevents duplicates.
 */
import { and, asc, desc, eq, gt, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  musicPlaylistSongs,
  musicPlaylists,
  musicSongs,
  uploadIntents,
  users,
} from "@/db/schema";
import { trackToSnapshot } from "@/lib/music/providers";
import { songToTrack } from "@/lib/music/song-track";
import type { CatalogSong } from "@/lib/music/song-track";
import { lyricMatchKey } from "@/lib/music/lyrics";
import { FORMER_STAFF_LABEL, publicStaffLabel } from "@/lib/permissions";
import { logger } from "@/lib/log";
import { containsPattern } from "@/lib/like";
import { platformRows } from "@/lib/platform-write-lock";
import { markCatalogUploadsAttached } from "@/lib/uploads";

export type { CatalogSong };

export type SongRow = typeof musicSongs.$inferSelect;
export type PlaylistRow = typeof musicPlaylists.$inferSelect;



export type PlaylistVisibility = "public" | "private" | "collaborative";

export type PlaylistSummary = {
  id: string;
  title: string;
  description: string | null;
  origin: string;
  visibility: PlaylistVisibility;
  chatId: string | null;
  songCount: number;
  coverUrl: string | null;
  /** Up to 4 song cover URLs for a 2x2 mosaic when no custom coverUrl is set. */
  mosaicCovers?: string[];
  createdBy: string;
  /** The creator's public credit (staff nickname / display name), like CatalogSong.addedBy. */
  createdByLabel: string | null;
  createdAt: string;
};

export type PlaylistDetail = PlaylistSummary & { songs: CatalogSong[] };

const MAX_CATALOG_PAGE = 1000;

function clean(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, max);
}

/** LRC text sanity: bounded, control-free; null/empty means "none". */
function validateLyrics(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = clean(value, 24_000);
  return v || null;
}

/** Scrubber peaks sanity: ≤256 finite 0..1 amplitudes; anything else is none. */
function validatePeaks(value: number[] | null | undefined): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256) return null;
  const peaks = value.map((p) => (Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0));
  return peaks.some((p) => p > 0) ? peaks : null;
}

export function rowToSong(r: SongRow): CatalogSong {
  return {
    id: r.id,
    title: r.title,
    artist: r.artist,
    album: r.album,
    genre: r.genre ?? null,
    year: r.year ?? null,
    artworkUrl: r.artworkUrl,
    audioUrl: r.audioUrl,
    durationMs: r.durationMs ?? null,
    trackNumber: r.trackNumber ?? null,
    bpm: r.bpm ?? null,
    musicalKey: r.musicalKey ?? null,
    mood: r.mood ?? null,
    canvasUrl: r.canvasUrl ?? null,
    chorusStartMs: r.chorusStartMs ?? null,
    syncedLyrics: r.syncedLyrics ?? null,
    waveformPeaks: Array.isArray(r.waveformPeaks) ? (r.waveformPeaks as number[]) : null,
    plays: r.plays,
    uploadedBy: r.uploadedBy,
    addedBy: null,
    createdAt: r.createdAt.toISOString(),
  };
}

/*
 * ── Attribution ─────────────────────────────────────────────────────────────
 *
 * The catalog is public, so who added a song is public too — but credited under
 * the uploader's STAFF NICKNAME (their chosen alias), never their account data.
 * The label is resolved here, on the server, by the same precedence every time
 * (see publicStaffLabel): nickname → display name while they are staff → the
 * neutral "MatChat staff" for an ex-staff member who never set one. A nickname
 * outlives the role on purpose — it was a public alias, not a private name.
 */

/** Resolve public labels for many uploader/creator ids in ONE users query. */
async function staffLabelsFor(
  db: Db,
  ids: string[]
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id))));
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      platformRole: users.platformRole,
      staffNickname: users.staffNickname,
    })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((u) => [u.id, publicStaffLabel(u)]));
}

/** Attach `addedBy` labels to catalog songs (batch: one users query per read). */
async function withUploaderLabels(db: Db, songs: CatalogSong[]): Promise<CatalogSong[]> {
  const labels = await staffLabelsFor(db, songs.map((s) => s.uploadedBy));
  return songs.map((s) => ({ ...s, addedBy: labels.get(s.uploadedBy) ?? FORMER_STAFF_LABEL }));
}

export { songToTrack };

export function songSnapshot(s: CatalogSong) {
  return trackToSnapshot(songToTrack(s));
}

export type CreateSongInput = {
  title: string;
  artist: string;
  album: string;
  genre?: string;
  year?: number;
  trackNumber?: number;
  audioUrl: string;
  audioKey?: string;
  audioSha256?: string;
  artworkUrl: string;
  artworkKey?: string;
  audioMime?: string;
  durationMs?: number;
  bpm?: number;
  musicalKey?: string;
  mood?: string;
  canvasUrl?: string;
  chorusStartMs?: number;
  /** LRC text from the duration-verified online match (never a guess). */
  syncedLyrics?: string;
  /** Real amplitude peaks for the scrubber (computed from the decoded audio). */
  waveformPeaks?: number[];
};

/**
 * Duplicate detection for the catalog: identical audio bytes (SHA-256), or the
 * same song under name normalization (case/punctuation-insensitive, per
 * lyricMatchKey) when the album agrees or the durations sit within 5s — so
 * re-uploading "Bohemian Rhapsody" bounces while two different "Intro"s can
 * coexist. Returns the existing row so the caller can say WHICH song it is.
 * Catalog writes are admin-only and low-rate; the light-column read is the
 * simplest correct answer at catalog scale.
 */
export async function findDuplicateSong(
  db: Db,
  input: { title: string; artist: string; album: string; durationMs: number | null; audioSha256: string | null },
  excludeId?: string,
): Promise<{ id: string; title: string; artist: string } | null> {
  if (input.audioSha256) {
    const byHash = await db
      .select({ id: musicSongs.id, title: musicSongs.title, artist: musicSongs.artist })
      .from(musicSongs)
      .where(eq(musicSongs.audioSha256, input.audioSha256))
      .limit(2);
    const hit = byHash.find((r) => r.id !== excludeId);
    if (hit) return hit;
  }
  const tKey = lyricMatchKey(input.title);
  const aKey = lyricMatchKey(input.artist);
  const alKey = lyricMatchKey(input.album);
  const rows = await db.select({
    id: musicSongs.id,
    title: musicSongs.title,
    artist: musicSongs.artist,
    album: musicSongs.album,
    durationMs: musicSongs.durationMs,
  }).from(musicSongs);
  for (const r of rows) {
    if (r.id === excludeId) continue;
    if (lyricMatchKey(r.title) !== tKey || lyricMatchKey(r.artist) !== aKey) continue;
    const sameAlbum = lyricMatchKey(r.album) === alKey;
    const closeDuration =
      input.durationMs != null && r.durationMs != null && Math.abs(r.durationMs - input.durationMs) <= 5000;
    if (sameAlbum || closeDuration) return r;
  }
  return null;
}

/**
 * Insert a catalog song. Title/artist/album/cover are REQUIRED here — this is
 * the "no broken files called ekxoo91" guarantee, enforced at the data layer.
 * Duplicates (same bytes, or same song under the same name) are refused here
 * too, so create-one and create-batch cannot disagree.
 */
export async function createSong(
  db: Db,
  adminId: string,
  input: CreateSongInput
): Promise<CatalogSong> {
  const title = clean(input.title, 200);
  const artist = clean(input.artist, 200);
  const album = clean(input.album, 200);
  const artworkUrl = clean(input.artworkUrl, 2000);
  const audioUrl = clean(input.audioUrl, 2000);
  if (!title) throw new Error("Song title is required");
  if (!artist) throw new Error("Artist is required");
  if (!album) throw new Error("Album is required");
  if (!artworkUrl) throw new Error("Cover art is required");
  if (!audioUrl) throw new Error("Audio file is required");
  if (input.audioKey && input.audioKey.length > 300) throw new Error("Bad audio key");
  if (input.artworkKey && input.artworkKey.length > 300) throw new Error("Bad artwork key");
  if (input.durationMs != null && (!Number.isFinite(input.durationMs) || input.durationMs < 0 || input.durationMs > 86_400_000)) {
    throw new Error("Bad duration");
  }
  if (input.year != null && !(Number.isInteger(input.year) && input.year >= 1900 && input.year <= 2100)) {
    throw new Error("Year must be a real year");
  }
  if (input.trackNumber != null && !(Number.isInteger(input.trackNumber) && input.trackNumber >= 1 && input.trackNumber <= 9999)) {
    throw new Error("Bad track number");
  }
  const audioSha256 = input.audioSha256 ? input.audioSha256.toLowerCase() : null;
  if (audioSha256 && !/^[0-9a-f]{64}$/.test(audioSha256)) throw new Error("Bad audio hash");
  const syncedLyrics = validateLyrics(input.syncedLyrics);
  const waveformPeaks = validatePeaks(input.waveformPeaks);
  const duplicate = await findDuplicateSong(db, { title, artist, album, durationMs: input.durationMs ?? null, audioSha256 });
  if (duplicate) throw new Error(`Already in catalog: “${duplicate.title}” by ${duplicate.artist}`);

  let row: typeof musicSongs.$inferSelect | undefined;
  try {
    [row] = await db
      .insert(musicSongs)
      .values({
        title,
        artist,
        album,
        ...(input.genre ? { genre: clean(input.genre, 60) } : {}),
        ...(input.year != null ? { year: input.year } : {}),
        ...(input.trackNumber != null ? { trackNumber: input.trackNumber } : {}),
        audioUrl,
        audioKey: input.audioKey ?? null,
        audioSha256,
        artworkUrl,
        artworkKey: input.artworkKey ?? null,
        audioMime: input.audioMime ? clean(input.audioMime, 100) : null,
        durationMs: input.durationMs ?? null,
        bpm: input.bpm != null && input.bpm >= 40 && input.bpm <= 240 ? Math.round(input.bpm) : null,
        musicalKey: input.musicalKey ? clean(input.musicalKey, 16) : null,
      mood: input.mood ? clean(input.mood, 40) : null,
      canvasUrl: input.canvasUrl ? clean(input.canvasUrl, 2000) : null,
      chorusStartMs: input.chorusStartMs != null && input.chorusStartMs >= 0 ? Math.round(input.chorusStartMs) : null,
      syncedLyrics,
      waveformPeaks,
      uploadedBy: adminId,
    })
      .returning();
  } catch (err) {
    // The unique hash index catches the race the pre-check cannot (two
    // identical files created concurrently) — say it the same honest way.
    if (audioSha256 && /duplicate key/i.test(String(err))) {
      const raced = await findDuplicateSong(db, { title, artist, album, durationMs: input.durationMs ?? null, audioSha256 });
      if (raced) throw new Error(`Already in catalog: “${raced.title}” by ${raced.artist}`);
    }
    throw err;
  }
  const song = rowToSong(row!);

  // The row is committed — from here on the catalog references these objects,
  // so their "completed, never attached" TTL must stop counting: the cleanup
  // sweep deletes unattached uploads past expiry, which is exactly how a live
  // catalog song's bytes used to disappear a day after being added. This runs
  // only AFTER the insert succeeds, on purpose: a failed insert throws before
  // this point, so an upload that never became a song stays cleanup-eligible.
  // Best-effort, because the song already exists if the mark fails — the row
  // is still safe (the sweep defers objects it cannot delete, and a retry
  // re-marks the same keys), and failing the save for a bookkeeping blip would
  // be the wrong trade. Key-scoped marking touches only the completed/
  // attached intents of exactly these keys, so nothing unrelated is touched.
  const referencedKeys = [input.audioKey, input.artworkKey].filter((k): k is string => !!k);
  if (referencedKeys.length > 0) {
    try {
      await markCatalogUploadsAttached(db, referencedKeys);
    } catch (err) {
      logger.warn("catalog song committed but its upload intents could not be marked attached", {
        code: "catalog_intent_mark_failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // The creator is staff (music.catalog), so their own song comes back already
  // credited — the manage sheet and any optimistic UI can render it as saved.
  return (await withUploaderLabels(db, [song]))[0]!;
}

/** Catalog search: ILIKE across title/artist/album/genre; empty q = browse newest. */
export async function searchSongs(
  db: Db,
  q: string,
  limit = 40
): Promise<CatalogSong[]> {
  const capped = Math.min(MAX_CATALOG_PAGE, Math.max(1, limit));
  const query = clean(q, 100);
  if (query) {
    const like = `%${query.replace(/[%_]/g, "\\$&")}%`;
    const rows = await db
      .select()
      .from(musicSongs)
      .where(
        or(
          ilike(musicSongs.title, like),
          ilike(musicSongs.artist, like),
          ilike(musicSongs.album, like),
          ilike(musicSongs.genre, like)
        )
      )
      .orderBy(desc(musicSongs.plays), desc(musicSongs.createdAt))
      .limit(capped);
    return await withUploaderLabels(db, rows.map(rowToSong));
  }
  const rows = await db
    .select()
    .from(musicSongs)
    .orderBy(desc(musicSongs.createdAt))
    .limit(capped);
  return await withUploaderLabels(db, rows.map(rowToSong));
}

export type CatalogPageSort = "recent" | "title" | "artist" | "album";
type CatalogCursor = { q: string; genre: string; sort: CatalogPageSort; key: string; id: string };

/** A bounded, stable keyset page over the complete catalog, not an in-memory slice. */
export async function searchSongsPage(db: Db, options: { q: string; genre: string; sort: CatalogPageSort; cursor?: string; limit?: number }): Promise<{ items: CatalogSong[]; nextCursor: string | null }> {
  const q = clean(options.q, 100), genre = clean(options.genre, 60), sort = options.sort;
  const size = Math.max(1, Math.min(100, options.limit ?? 50));
  let cursor: CatalogCursor | null = null;
  if (options.cursor) {
    try {
      const v = JSON.parse(Buffer.from(options.cursor, "base64url").toString()) as CatalogCursor;
      if (!v || v.q !== q || v.genre !== genre || v.sort !== sort || typeof v.key !== "string" || v.key.length > 256 ||
        typeof v.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.id) ||
        (sort === "recent" && !Number.isFinite(Date.parse(v.key)))) throw new Error();
      cursor = v;
    } catch { throw new Error("Invalid catalog cursor"); }
  }
  // Truncate to milliseconds before comparison, matching JavaScript's date
  // precision; UUID breaks ties so no rows are skipped within a millisecond.
  const sortKey: SQL = sort === "recent" ? sql`date_trunc('milliseconds', ${musicSongs.createdAt})` : sql`lower(${musicSongs[sort]})`;
  const conditions: SQL[] = [];
  if (q) {
    const like = containsPattern(q);
    conditions.push(or(ilike(musicSongs.title, like), ilike(musicSongs.artist, like), ilike(musicSongs.album, like), ilike(musicSongs.genre, like))!);
  }
  if (genre) conditions.push(sql`exists (select 1 from regexp_split_to_table(coalesce(${musicSongs.genre}, ''), '[,;/|]') as g(value) where lower(btrim(g.value)) = lower(${genre}))`);
  if (cursor) {
    const key = sort === "recent" ? sql`${cursor.key}::timestamptz` : sql`${cursor.key}`;
    conditions.push(sort === "recent"
      ? or(sql`${sortKey} < ${key}`, and(sql`${sortKey} = ${key}`, lt(musicSongs.id, cursor.id)))!
      : or(sql`${sortKey} > ${key}`, and(sql`${sortKey} = ${key}`, gt(musicSongs.id, cursor.id)))!);
  }
  const rows = await db.select({ song: musicSongs, key: sql<string>`${sortKey}::text` }).from(musicSongs)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(sort === "recent" ? desc(sortKey) : asc(sortKey), sort === "recent" ? desc(musicSongs.id) : asc(musicSongs.id))
    .limit(size + 1);
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  const nextCursor = rows.length > size && last
    ? Buffer.from(JSON.stringify({ q, genre, sort, key: last.key, id: last.song.id } satisfies CatalogCursor)).toString("base64url") : null;
  return { items: await withUploaderLabels(db, page.map(({ song }) => rowToSong(song))), nextCursor };
}

export async function getSongsByIds(db: Db, ids: string[]): Promise<CatalogSong[]> {
  const clean = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 100);
  if (clean.length === 0) return [];
  const rows = await db.select().from(musicSongs).where(inArray(musicSongs.id, clean));
  // Preserve the caller's order.
  const byId = new Map(rows.map((r) => [r.id, rowToSong(r)]));
  const songs = clean.map((id) => byId.get(id)).filter((s): s is CatalogSong => !!s);
  return await withUploaderLabels(db, songs);
}

export async function songById(db: Db, id: string): Promise<CatalogSong | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(musicSongs).where(eq(musicSongs.id, id)).limit(1);
  return row ? rowToSong(row) : null;
}

/**
 * Update display metadata — and optionally replace the cover, but only with an
 * upload the caller already verified (the route runs verifyCatalogUpload on
 * the new key first, exactly like create; this layer never trusts raw URLs).
 * Media ownership never changes: `uploadedBy` stays the original uploader.
 */
export async function updateSongMetadata(
  db: Db,
  id: string,
  input: {
    title: string;
    artist: string;
    album: string;
    genre: string | null;
    year: number | null;
    trackNumber?: number | null;
    /** Enrichment fields (analysis backfill, lyrics) — all derived metadata. */
    bpm?: number | null;
    musicalKey?: string | null;
    syncedLyrics?: string | null;
    waveformPeaks?: number[] | null;
    audioSha256?: string | null;
    artworkUrl?: string;
    artworkKey?: string | null;
  },
): Promise<CatalogSong | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const title = clean(input.title, 200), artist = clean(input.artist, 200), album = clean(input.album, 200);
  if (!title || !artist || !album) throw new Error("Title, artist and album are required");
  if (input.year !== null && (!Number.isInteger(input.year) || input.year < 1900 || input.year > 2100)) throw new Error("Year must be a real year");
  if (input.trackNumber != null && !(Number.isInteger(input.trackNumber) && input.trackNumber >= 1 && input.trackNumber <= 9999)) {
    throw new Error("Bad track number");
  }
  if (input.bpm != null && !(Number.isInteger(input.bpm) && input.bpm >= 40 && input.bpm <= 240)) throw new Error("Bad BPM");
  const genre = input.genre ? clean(input.genre, 60) || null : null;
  const set: Partial<SongRow> & { updatedAt: Date } = { title, artist, album, genre, year: input.year, updatedAt: new Date() };
  if (input.trackNumber !== undefined) set.trackNumber = input.trackNumber ?? null;
  if (input.bpm !== undefined) set.bpm = input.bpm ?? null;
  if (input.musicalKey !== undefined) set.musicalKey = input.musicalKey ? clean(input.musicalKey, 16) || null : null;
  if (input.syncedLyrics !== undefined) set.syncedLyrics = validateLyrics(input.syncedLyrics);
  if (input.waveformPeaks !== undefined) set.waveformPeaks = validatePeaks(input.waveformPeaks);
  if (input.audioSha256 !== undefined && input.audioSha256 !== null) {
    const sha = input.audioSha256.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("Bad audio hash");
    // Hash backfill is also a duplicate detector — refuse to label a row with
    // bytes that another row already owns, and say which song it is.
    const duplicate = await findDuplicateSong(
      db,
      { title, artist, album, durationMs: null, audioSha256: sha },
      id,
    );
    if (duplicate) throw new Error(`Same audio as “${duplicate.title}” by ${duplicate.artist} — already in the catalog`);
    set.audioSha256 = sha;
  }
  if (input.artworkUrl) {
    const artworkUrl = clean(input.artworkUrl, 2000);
    if (!artworkUrl) throw new Error("Cover art is required");
    set.artworkUrl = artworkUrl;
    set.artworkKey = input.artworkKey ? clean(input.artworkKey, 300) : null;
  }
  const [row] = await db.update(musicSongs).set(set).where(eq(musicSongs.id, id)).returning();
  if (!row) return null;
  // Same best-effort attached-marking as create: the replacement cover's upload
  // intent is now catalog media and its TTL clock must stop.
  if (set.artworkKey) {
    try {
      await markCatalogUploadsAttached(db, [set.artworkKey]);
    } catch (err) {
      logger.warn("catalog cover replaced but its upload intent could not be marked attached", {
        code: "catalog_intent_mark_failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return rowToSong(row);
}

/** Best-effort popularity bump — called from the play-history write path. */
export async function incrementSongPlay(db: Db, songId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(songId)) return;
  await db
    .update(musicSongs)
    .set({ plays: sql`${musicSongs.plays} + 1` })
    .where(eq(musicSongs.id, songId));
}

export async function deleteSong(db: Db, songId: string): Promise<boolean> {
  const deleted = await db
    .delete(musicSongs)
    .where(eq(musicSongs.id, songId))
    .returning({ id: musicSongs.id });
  return deleted.length > 0;
}

/** Which of these object keys are referenced by a catalog row (art OR audio)? */
export async function catalogKeysExist(db: Db, keys: string[]): Promise<Set<string>> {
  const valid = keys.filter((k) => k.length > 0 && k.length <= 300);
  if (valid.length === 0) return new Set();
  const rows = await db
    .select({ audioKey: musicSongs.audioKey, artworkKey: musicSongs.artworkKey })
    .from(musicSongs)
    .where(or(inArray(musicSongs.audioKey, valid), inArray(musicSongs.artworkKey, valid)));
  const out = new Set<string>();
  for (const r of rows) {
    if (r.audioKey) out.add(r.audioKey);
    if (r.artworkKey) out.add(r.artworkKey);
  }
  return out;
}

/* ── playlists ────────────────────────────────────────────────────────────── */

async function summarize(db: Db, rows: PlaylistRow[]): Promise<PlaylistSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const counts = await db
    .select({
      playlistId: musicPlaylistSongs.playlistId,
      count: sql<number>`count(*)::int`,
    })
    .from(musicPlaylistSongs)
    .where(inArray(musicPlaylistSongs.playlistId, ids))
    .groupBy(musicPlaylistSongs.playlistId);
  const countMap = new Map(counts.map((c) => [c.playlistId, Number(c.count)]));

  // Cover = artwork of the first song (lowest position) in each playlist.
  const covers = await db
    .select({
      playlistId: musicPlaylistSongs.playlistId,
      position: musicPlaylistSongs.position,
      artworkUrl: musicSongs.artworkUrl,
    })
    .from(musicPlaylistSongs)
    .innerJoin(musicSongs, eq(musicSongs.id, musicPlaylistSongs.songId))
    .where(inArray(musicPlaylistSongs.playlistId, ids))
    .orderBy(asc(musicPlaylistSongs.position));
  const coverMap = new Map<string, string>();
  const mosaicMap = new Map<string, string[]>();
  for (const c of covers) {
    if (!coverMap.has(c.playlistId)) coverMap.set(c.playlistId, c.artworkUrl);
    const list = mosaicMap.get(c.playlistId) ?? [];
    if (list.length < 4 && !list.includes(c.artworkUrl)) {
      list.push(c.artworkUrl);
      mosaicMap.set(c.playlistId, list);
    }
  }

  // Playlist credit: staff playlists use publicStaffLabel (preserving FORMER_STAFF_LABEL
  // on demoted curators); user-created playlists credit the creator's displayName / @username.
  const creatorIds = Array.from(
    new Set(rows.map((r) => r.createdBy).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))
  );
  const creatorUsers =
    creatorIds.length > 0
      ? await db
          .select({
            id: users.id,
            username: users.username,
            name: users.name,
            displayName: users.displayName,
            platformRole: users.platformRole,
            staffNickname: users.staffNickname,
          })
          .from(users)
          .where(inArray(users.id, creatorIds))
      : [];
  const creatorUserMap = new Map(creatorUsers.map((u) => [u.id, u]));

  return rows.map((r) => {
    const u = creatorUserMap.get(r.createdBy);
    const label =
      r.origin === "user"
        ? u
          ? u.displayName || u.name || `@${u.username}`
          : "Member"
        : u
          ? publicStaffLabel(u)
          : FORMER_STAFF_LABEL;
    const vis: PlaylistVisibility =
      r.visibility === "private" || r.visibility === "collaborative"
        ? r.visibility
        : "public";
    return {
      id: r.id,
      title: r.title,
      description: r.description ?? null,
      origin: r.origin,
      visibility: vis,
      chatId: r.chatId ?? null,
      songCount: countMap.get(r.id) ?? 0,
      coverUrl: r.coverUrl || coverMap.get(r.id) || null,
      mosaicCovers: mosaicMap.get(r.id) ?? [],
      createdBy: r.createdBy,
      createdByLabel: label,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

export async function listPlaylists(db: Db, limit = 50): Promise<PlaylistSummary[]> {
  const rows = await db
    .select()
    .from(musicPlaylists)
    .where(eq(musicPlaylists.visibility, "public"))
    .orderBy(desc(musicPlaylists.createdAt))
    .limit(Math.min(100, Math.max(1, limit)));
  return summarize(db, rows);
}

/** List personal + collaborative playlists accessible to `userId`. */
export async function listUserPlaylists(db: Db, userId: string): Promise<PlaylistSummary[]> {
  const [ownRows, memberChats] = await Promise.all([
    db
      .select()
      .from(musicPlaylists)
      .where(eq(musicPlaylists.createdBy, userId))
      .orderBy(desc(musicPlaylists.createdAt))
      .limit(100),
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, userId)),
  ]);
  const chatIds = memberChats.map((m) => m.chatId);
  const collabRows =
    chatIds.length > 0
      ? await db
          .select()
          .from(musicPlaylists)
          .where(inArray(musicPlaylists.chatId, chatIds))
          .limit(50)
      : [];
  const merged = new Map<string, PlaylistRow>();
  for (const r of ownRows) merged.set(r.id, r);
  for (const r of collabRows) {
    if (r.visibility === "collaborative") merged.set(r.id, r);
  }
  const sorted = [...merged.values()].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );
  return summarize(db, sorted);
}

export async function canViewPlaylist(
  db: Db,
  playlist: Pick<PlaylistSummary, "visibility" | "createdBy" | "chatId">,
  viewerId: string
): Promise<boolean> {
  if (playlist.visibility === "public") return true;
  if (playlist.createdBy === viewerId) return true;
  if (playlist.visibility === "collaborative" && playlist.chatId) {
    const [part] = await db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(
        and(
          eq(chatParticipants.chatId, playlist.chatId),
          eq(chatParticipants.userId, viewerId)
        )
      )
      .limit(1);
    return !!part;
  }
  return false;
}

export async function canCollaborateOnPlaylist(
  db: Db,
  playlist: Pick<PlaylistSummary, "origin" | "visibility" | "createdBy" | "chatId">,
  actorId: string
): Promise<boolean> {
  if (playlist.createdBy === actorId && playlist.origin === "user") return true;
  if (playlist.visibility === "collaborative" && playlist.chatId) {
    const [part] = await db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(
        and(
          eq(chatParticipants.chatId, playlist.chatId),
          eq(chatParticipants.userId, actorId)
        )
      )
      .limit(1);
    return !!part;
  }
  return false;
}

export async function playlistDetail(db: Db, id: string): Promise<PlaylistDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(musicPlaylists).where(eq(musicPlaylists.id, id)).limit(1);
  if (!row) return null;
  const [summary] = await summarize(db, [row]);
  const songRows = await db
    .select({ song: musicSongs })
    .from(musicPlaylistSongs)
    .innerJoin(musicSongs, eq(musicSongs.id, musicPlaylistSongs.songId))
    .where(eq(musicPlaylistSongs.playlistId, id))
    .orderBy(asc(musicPlaylistSongs.position), asc(musicPlaylistSongs.addedAt), asc(musicPlaylistSongs.id));
  return {
    ...summary!,
    songs: await withUploaderLabels(db, songRows.map((r) => rowToSong(r.song))),
  };
}

export async function createPlaylist(
  db: Db,
  creatorId: string,
  input: {
    title: string;
    description?: string;
    songIds?: string[];
    origin?: "manual" | "ai" | "user";
    visibility?: PlaylistVisibility;
    chatId?: string | null;
    coverUrl?: string | null;
  }
): Promise<PlaylistDetail> {
  const title = clean(input.title, 200);
  if (!title) throw new Error("Playlist title is required");
  const visibility: PlaylistVisibility =
    input.visibility === "private" || input.visibility === "collaborative"
      ? input.visibility
      : "public";
  if (visibility === "collaborative") {
    if (!input.chatId || !/^[0-9a-f-]{36}$/i.test(input.chatId)) {
      throw new Error("A collaborative playlist must be linked to a group chat");
    }
    const [group] = await db
      .select({ type: chats.type })
      .from(chats)
      .innerJoin(chatParticipants, eq(chatParticipants.chatId, chats.id))
      .where(and(eq(chats.id, input.chatId), eq(chatParticipants.userId, creatorId)))
      .limit(1);
    if (!group || group.type !== "group") {
      throw new Error("You must be a member of that group to create a collaborative playlist");
    }
  }
  const origin =
    input.origin === "ai" ? "ai" : input.origin === "user" ? "user" : "manual";
  const [row] = await db
    .insert(musicPlaylists)
    .values({
      title,
      ...(input.description ? { description: clean(input.description, 500) } : {}),
      createdBy: creatorId,
      origin,
      visibility,
      chatId: visibility === "collaborative" ? input.chatId ?? null : null,
      coverUrl: input.coverUrl?.trim() || null,
    })
    .returning();
  if (input.songIds?.length) {
    await addSongsToPlaylist(db, row!.id, input.songIds, creatorId);
  }
  const detail = await playlistDetail(db, row!.id);
  return detail!;
}

const playlistUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** All playlist membership writers take the same transaction-scoped lock.
 * The mutation is a *separate* statement, so Neon READ COMMITTED sees the
 * winner's state after waiting; interactive transactions aren't available on
 * Neon HTTP. PGlite uses the same statements in a callback transaction.
 */
async function playlistWrite(db: Db, playlistId: string, mutation: SQL): Promise<unknown> {
  if (!playlistUuid.test(playlistId)) throw new Error("Bad playlist");
  const lock = sql`select pg_advisory_xact_lock(hashtextextended(${`matchat:playlist-songs:${playlistId.toLowerCase()}`}, 0))`;
  const write = sql`with changed as (${mutation}), touched as (
    update music_playlists set updated_at = clock_timestamp()
    where id = ${playlistId}::uuid and exists (select 1 from changed)
  ) select * from changed`;
  if (typeof db.batch === "function") {
    const result = await db.batch([db.execute(lock), db.execute(write)]);
    return result[1];
  }
  return db.transaction(async (tx) => {
    await tx.execute(lock);
    return tx.execute(write);
  });
}

/** Append without position races or partially committed batches. */
export async function addSongsToPlaylist(db: Db, playlistId: string, songIds: string[], adminId: string): Promise<number> {
  const ids = Array.from(new Set(songIds.filter((id) => playlistUuid.test(id)).map((id) => id.toLowerCase()))).slice(0, 200);
  if (!ids.length) return 0;
  const input = sql.join(ids.map((id, i) => sql`(${id}::uuid, ${i}::int)`), sql`, `);
  const result = await playlistWrite(db, playlistId, sql`
    with incoming(song_id, ordinal) as (values ${input}),
      base as (select coalesce(max(position), -1)::int as pos from music_playlist_songs where playlist_id = ${playlistId}::uuid)
    insert into music_playlist_songs (playlist_id, song_id, position, added_by)
    select ${playlistId}::uuid, incoming.song_id, base.pos + incoming.ordinal + 1, ${adminId}::uuid
    from incoming cross join base
    order by incoming.ordinal
    on conflict (playlist_id, song_id) do nothing returning id`);
  return platformRows(result).length;
}

export async function removeSongsFromPlaylist(db: Db, playlistId: string, songIds: string[]): Promise<number> {
  const ids = Array.from(new Set(songIds.filter((id) => playlistUuid.test(id)))).slice(0, 200);
  if (!ids.length) return 0;
  const values = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const result = await playlistWrite(db, playlistId, sql`delete from music_playlist_songs
    where playlist_id = ${playlistId}::uuid and song_id in (${values}) returning id`);
  return platformRows(result).length;
}

export async function removeSongFromPlaylist(db: Db, playlistId: string, songId: string): Promise<boolean> {
  return (await removeSongsFromPlaylist(db, playlistId, [songId])) > 0;
}

/** Legacy replacement requires the full current membership; reject stale lists. */
export async function reorderPlaylistSongs(db: Db, playlistId: string, orderedSongIds: string[]): Promise<boolean> {
  const ids = orderedSongIds.map((id) => id.toLowerCase());
  if (!ids.length || ids.length > 200 || ids.some((id) => !playlistUuid.test(id)) || new Set(ids).size !== ids.length) return false;
  const input = sql.join(ids.map((id, i) => sql`(${id}::uuid, ${i}::int)`), sql`, `);
  const result = await playlistWrite(db, playlistId, sql`
    with wanted(song_id, pos) as (values ${input}),
    valid as (select 1 where
      (select count(*) from music_playlist_songs where playlist_id = ${playlistId}::uuid) = ${ids.length}
      and (select count(*) from music_playlist_songs p join wanted w on p.song_id = w.song_id where p.playlist_id = ${playlistId}::uuid) = ${ids.length})
    update music_playlist_songs p set position = w.pos from wanted w, valid
    where p.playlist_id = ${playlistId}::uuid and p.song_id = w.song_id returning p.id`);
  return platformRows(result).length === ids.length;
}

/** Move one adjacent pair against current server order, or reject a stale view.
 * Normalising positions also repairs old duplicate/gapped positions. Work is
 * independent of the request payload size and supports playlists over 200.
 */
export async function movePlaylistSong(db: Db, playlistId: string, songId: string, neighborId: string, direction: "up" | "down"): Promise<boolean> {
  if (!playlistUuid.test(songId) || !playlistUuid.test(neighborId) || songId.toLowerCase() === neighborId.toLowerCase()) return false;
  const delta = direction === "up" ? -1 : 1;
  const result = await playlistWrite(db, playlistId, sql`
    with ranked as materialized (
      select id, song_id, row_number() over (order by position, added_at, id)::int - 1 as pos
      from music_playlist_songs where playlist_id = ${playlistId}::uuid
    ), pair as (
      select a.pos as src, b.pos as dst from ranked a cross join ranked b
      where a.song_id = ${songId}::uuid and b.song_id = ${neighborId}::uuid and b.pos = a.pos + ${delta}
    )
    update music_playlist_songs p set position = case when r.pos = pair.src then pair.dst when r.pos = pair.dst then pair.src else r.pos end
    from ranked r, pair where p.id = r.id returning p.id`);
  return platformRows(result).length > 0;
}

export async function updatePlaylist(
  db: Db,
  playlistId: string,
  patch: {
    title?: string;
    description?: string | null;
    visibility?: PlaylistVisibility;
    coverUrl?: string | null;
  }
): Promise<boolean> {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.title != null) {
    const title = clean(patch.title, 200);
    if (!title) throw new Error("Playlist title is required");
    set.title = title;
  }
  if (patch.description !== undefined) {
    set.description = patch.description == null ? null : clean(patch.description, 500);
  }
  if (patch.visibility !== undefined) {
    set.visibility = patch.visibility;
  }
  if (patch.coverUrl !== undefined) {
    set.coverUrl = patch.coverUrl ? patch.coverUrl.trim().slice(0, 2048) : null;
  }
  const updated = await db
    .update(musicPlaylists)
    .set(set)
    .where(eq(musicPlaylists.id, playlistId))
    .returning({ id: musicPlaylists.id });
  return updated.length > 0;
}

export async function deletePlaylist(db: Db, playlistId: string): Promise<boolean> {
  const deleted = await db
    .delete(musicPlaylists)
    .where(eq(musicPlaylists.id, playlistId))
    .returning({ id: musicPlaylists.id });
  return deleted.length > 0;
}

export async function catalogCounts(
  db: Db
): Promise<{ songs: number; playlists: number }> {
  const [s] = await db.select({ v: sql<number>`count(*)::int` }).from(musicSongs);
  const [p] = await db.select({ v: sql<number>`count(*)::int` }).from(musicPlaylists);
  return { songs: Number(s?.v ?? 0), playlists: Number(p?.v ?? 0) };
}

/**
 * Verify an uploaded object is real, complete, and of the claimed kind — by
 * reading its upload-intent row, which the upload pipeline wrote AFTER sniffing
 * the actual bytes. This is the anti-"ekxoo91" check on the server side: a
 * catalog song cannot reference a pending, failed, or wrongly-typed upload.
 * Returns the sniffed mime type on success.
 */
export async function verifyCatalogUpload(
  db: Db,
  key: string,
  expect: "audio" | "image"
): Promise<{ ok: true; mime: string } | { ok: false; reason: string }> {
  if (!key || key.length > 300) return { ok: false, reason: "Bad file reference" };
  const [row] = await db
    .select({ status: uploadIntents.status, detectedType: uploadIntents.detectedType })
    .from(uploadIntents)
    .where(eq(uploadIntents.objectKey, key))
    .limit(1);
  if (!row || row.status !== "completed") {
    return { ok: false, reason: "That file hasn't finished uploading" };
  }
  const mime = row.detectedType ?? "";
  if (expect === "audio" && !mime.startsWith("audio/")) {
    return { ok: false, reason: "The audio slot needs an actual audio file" };
  }
  if (expect === "image" && !mime.startsWith("image/")) {
    return { ok: false, reason: "The cover slot needs an actual image file" };
  }
  return { ok: true, mime };
}
