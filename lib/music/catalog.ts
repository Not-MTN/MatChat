/**
 * Data layer for the admin-curated song catalog and playlists.
 *
 * Design rules this file enforces for every caller:
 *   • REQUIRED metadata is required here, not just in the route — a song row
 *     without title/artist/album/cover cannot exist.
 *   • Every song maps to the SAME MusicTrack shape the player already speaks
 *     (provider "matchat", trackId = song id), so likes, history, the queue and
 *     chat shares keep working unchanged.
 *   • Playlist order is an integer position maintained in JS; the unique
 *     (playlist, song) index makes re-adding a no-op instead of a dupe.
 */
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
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
import { FORMER_STAFF_LABEL, publicStaffLabel } from "@/lib/permissions";
import { logger } from "@/lib/log";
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
  audioUrl: string;
  audioKey?: string;
  artworkUrl: string;
  artworkKey?: string;
  audioMime?: string;
  durationMs?: number;
  bpm?: number;
  musicalKey?: string;
  mood?: string;
  canvasUrl?: string;
  chorusStartMs?: number;
};

/**
 * Insert a catalog song. Title/artist/album/cover are REQUIRED here — this is
 * the "no broken files called ekxoo91" guarantee, enforced at the data layer.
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

  const [row] = await db
    .insert(musicSongs)
    .values({
      title,
      artist,
      album,
      ...(input.genre ? { genre: clean(input.genre, 60) } : {}),
      ...(input.year != null ? { year: input.year } : {}),
      audioUrl,
      audioKey: input.audioKey ?? null,
      artworkUrl,
      artworkKey: input.artworkKey ?? null,
      audioMime: input.audioMime ? clean(input.audioMime, 100) : null,
      durationMs: input.durationMs ?? null,
      bpm: input.bpm != null && input.bpm >= 40 && input.bpm <= 240 ? Math.round(input.bpm) : null,
      musicalKey: input.musicalKey ? clean(input.musicalKey, 16) : null,
      mood: input.mood ? clean(input.mood, 40) : null,
      canvasUrl: input.canvasUrl ? clean(input.canvasUrl, 2000) : null,
      chorusStartMs: input.chorusStartMs != null && input.chorusStartMs >= 0 ? Math.round(input.chorusStartMs) : null,
      uploadedBy: adminId,
    })
    .returning();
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
    .orderBy(asc(musicPlaylistSongs.position), asc(musicPlaylistSongs.addedAt));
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

/** Append songs at the end of a playlist; duplicates are skipped, order kept. */
export async function addSongsToPlaylist(
  db: Db,
  playlistId: string,
  songIds: string[],
  adminId: string
): Promise<number> {
  if (!/^[0-9a-f-]{36}$/i.test(playlistId)) throw new Error("Bad playlist");
  const ids = songIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 100);
  if (ids.length === 0) return 0;
  const [{ maxPos }] = await db
    .select({ maxPos: sql<number>`coalesce(max(${musicPlaylistSongs.position}), -1)::int` })
    .from(musicPlaylistSongs)
    .where(eq(musicPlaylistSongs.playlistId, playlistId));
  let pos = Number(maxPos) + 1;
  let added = 0;
  for (const songId of ids) {
    const res = await db
      .insert(musicPlaylistSongs)
      .values({ playlistId, songId, position: pos, addedBy: adminId })
      .onConflictDoNothing()
      .returning({ id: musicPlaylistSongs.id });
    if (res.length > 0) {
      added += 1;
      pos += 1;
    }
  }
  await db.update(musicPlaylists).set({ updatedAt: new Date() }).where(eq(musicPlaylists.id, playlistId));
  return added;
}

export async function removeSongFromPlaylist(
  db: Db,
  playlistId: string,
  songId: string
): Promise<boolean> {
  const deleted = await db
    .delete(musicPlaylistSongs)
    .where(and(eq(musicPlaylistSongs.playlistId, playlistId), eq(musicPlaylistSongs.songId, songId)))
    .returning({ id: musicPlaylistSongs.id });
  return deleted.length > 0;
}

export async function reorderPlaylistSongs(
  db: Db,
  playlistId: string,
  orderedSongIds: string[]
): Promise<void> {
  const validIds = orderedSongIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200);
  for (let i = 0; i < validIds.length; i++) {
    await db
      .update(musicPlaylistSongs)
      .set({ position: i })
      .where(
        and(
          eq(musicPlaylistSongs.playlistId, playlistId),
          eq(musicPlaylistSongs.songId, validIds[i]!)
        )
      );
  }
  await db
    .update(musicPlaylists)
    .set({ updatedAt: new Date() })
    .where(eq(musicPlaylists.id, playlistId));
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
