/**
 * Vercel Blob store registry — pools, members, env names, key prefixes.
 *
 * ── WHY POOLS ────────────────────────────────────────────────────────────────
 * One Vercel Blob store fills up. When it does, every upload in the app fails
 * at once — photos, voice notes, songs, avatars — because they all shared the
 * same 1 GB. So stores are grouped by PURPOSE ("pools"), and each pool may have
 * several stores behind it that are filled in order: when store #1 is full the
 * next upload goes to #2, then #3. Splitting by purpose also means a burst of
 * videos can no longer crowd out a 40 KB avatar.
 *
 *   pool      key prefix     env family                    holds
 *   ───────── ────────────── ───────────────────────────── ──────────────────────────
 *   primary   attachments/   BLOB_READ_WRITE_TOKEN         everything written before
 *                                                          pools existed; the fallback
 *                                                          for any pool with no store
 *   photos    photos/        PHOTOS_BLOB_READ_WRITE_TOKEN  photo, sticker, gif, avatar
 *   videos    videos/        VIDEOS_BLOB_READ_WRITE_TOKEN  video, video_message
 *   audio     audio/         AUDIO_BLOB_READ_WRITE_TOKEN   voice notes, audio files
 *   files     files/         FILES_BLOB_READ_WRITE_TOKEN   documents and anything else
 *   songs     songs/         SONGS_BLOB_READ_WRITE_TOKEN   the music catalog (opt-in,
 *                                                          gated by `music.catalog`)
 *
 * A second, third … store in a pool is the same variable with a numeric suffix:
 * `VIDEOS_BLOB_READ_WRITE_TOKEN_2`, `VIDEOS_BLOB_READ_WRITE_TOKEN_3`. The
 * companion variables follow the same rule (`VIDEOS_BLOB_ACCESS_2`,
 * `VIDEOS_BLOB_STORE_ID_2`, `VIDEOS_BLOB_CAPACITY_MB_2`). Members are used in
 * numeric order; a gap in the numbering is skipped, not fatal.
 *
 * ── THE KEY NAMES THE STORE ──────────────────────────────────────────────────
 * The first path segment of an object key is the pool prefix plus the member
 * index when it is not the first: `photos/…` is photos#1, `photos2/…` is
 * photos#2, `songs3/…` is songs#3, and `attachments/…` is — as it has always
 * been — the original store. This is what lets reads, deletes and URL minting
 * find the right token from the key alone, with no database lookup, and what
 * keeps every URL ever handed out valid after this change: not one existing key
 * changes meaning.
 *
 * This module is pure (no I/O, no database) so it can be imported by anything
 * on the server, including the presign path and the upload routes.
 */

export const BLOB_POOLS = ["primary", "songs", "photos", "videos", "audio", "files"] as const;
export type BlobPool = (typeof BLOB_POOLS)[number];

/** A physical store: which pool it belongs to and its 1-based position in it. */
export type BlobStoreRef = { pool: BlobPool; index: number };

/** How many stores one pool may have (suffixes _2 … _9). */
export const MAX_STORES_PER_POOL = 9;

/**
 * Per-store byte budget when nothing more specific is configured. Vercel's
 * Hobby allowance is 1 GB; stopping 50 MB short leaves room for the bytes that
 * are in flight when the count is taken.
 */
export const DEFAULT_STORE_CAPACITY_MB = 950;

const POOL_PREFIX: Record<BlobPool, string> = {
  primary: "attachments",
  songs: "songs",
  photos: "photos",
  videos: "videos",
  audio: "audio",
  files: "files",
};

const PREFIX_POOL: Record<string, BlobPool> = Object.fromEntries(
  (Object.entries(POOL_PREFIX) as Array<[BlobPool, string]>).map(([pool, prefix]) => [prefix, pool])
) as Record<string, BlobPool>;

const POOL_ENV: Record<BlobPool, string> = {
  primary: "",
  songs: "SONGS_",
  photos: "PHOTOS_",
  videos: "VIDEOS_",
  audio: "AUDIO_",
  files: "FILES_",
};

export type BlobEnvKind = "READ_WRITE_TOKEN" | "ACCESS" | "STORE_ID" | "CAPACITY_MB";

export function isBlobPool(value: unknown): value is BlobPool {
  return typeof value === "string" && (BLOB_POOLS as readonly string[]).includes(value);
}

/** The environment variable that configures one aspect of one store. */
export function blobEnvName(ref: BlobStoreRef, kind: BlobEnvKind): string {
  const suffix = ref.index > 1 ? `_${ref.index}` : "";
  return `${POOL_ENV[ref.pool]}BLOB_${kind}${suffix}`;
}

function envValue(ref: BlobStoreRef, kind: BlobEnvKind): string | null {
  const raw = process.env[blobEnvName(ref, kind)];
  const v = raw?.trim();
  return v ? v : null;
}

/** The read-write token of one store, or null when that store is not configured. */
export function storeToken(ref: BlobStoreRef): string | null {
  return envValue(ref, "READ_WRITE_TOKEN");
}

/** Operator-declared access mode of one store, or null to auto-detect. */
export function storeAccessEnv(ref: BlobStoreRef): "public" | "private" | null {
  const v = (envValue(ref, "ACCESS") ?? "").toLowerCase();
  return v === "public" || v === "private" ? v : null;
}

/** BLOB_STORE_ID-style override of one store's id (only needed for odd tokens). */
export function storeIdEnv(ref: BlobStoreRef): string | null {
  return envValue(ref, "STORE_ID");
}

/**
 * The byte budget of one store: its own `…_CAPACITY_MB`, else the global
 * `BLOB_STORE_CAPACITY_MB`, else DEFAULT_STORE_CAPACITY_MB. `0` (or a negative
 * number) means "unlimited" — the right value for a Pro store, where a full
 * store is a bill, not a failure.
 */
export function storeCapacityBytes(ref: BlobStoreRef): number {
  const own = envValue(ref, "CAPACITY_MB");
  const global = process.env.BLOB_STORE_CAPACITY_MB?.trim();
  const raw = own ?? (global || String(DEFAULT_STORE_CAPACITY_MB));
  const mb = Number(raw);
  if (!Number.isFinite(mb)) return DEFAULT_STORE_CAPACITY_MB * 1024 * 1024;
  if (mb <= 0) return Number.POSITIVE_INFINITY;
  return Math.floor(mb * 1024 * 1024);
}

/** Configured members of a pool, in fill order. */
export function poolStores(pool: BlobPool): BlobStoreRef[] {
  const out: BlobStoreRef[] = [];
  for (let index = 1; index <= MAX_STORES_PER_POOL; index++) {
    const ref = { pool, index };
    if (storeToken(ref)) out.push(ref);
  }
  return out;
}

/** Every configured store across every pool. */
export function allBlobStores(): BlobStoreRef[] {
  return BLOB_POOLS.flatMap((pool) => poolStores(pool));
}

export function anyBlobStoreConfigured(): boolean {
  return BLOB_POOLS.some((pool) => poolStores(pool).length > 0);
}

/** True when a pool has at least one store of its own (not counting the primary fallback). */
export function poolConfigured(pool: BlobPool): boolean {
  return poolStores(pool).length > 0;
}

/**
 * The stores a write addressed to `pool` may use, in order: the pool's own
 * members, then — when it has none — the primary pool. A pool that is not
 * configured degrades to exactly what the app did before pools existed.
 */
export function writableStoresFor(pool: BlobPool): BlobStoreRef[] {
  const own = poolStores(pool);
  if (own.length > 0 || pool === "primary") return own;
  return poolStores("primary");
}

/** Stable id used as the accounting row key and in logs: "photos#2". */
export function storeId(ref: BlobStoreRef): string {
  return `${ref.pool}#${ref.index}`;
}

export function parseStoreId(id: string): BlobStoreRef | null {
  const m = /^([a-z]+)#(\d{1,2})$/.exec(id);
  if (!m || !isBlobPool(m[1])) return null;
  const index = Number(m[2]);
  return index >= 1 && index <= MAX_STORES_PER_POOL ? { pool: m[1], index } : null;
}

export function sameStore(a: BlobStoreRef, b: BlobStoreRef): boolean {
  return a.pool === b.pool && a.index === b.index;
}

/** The first key segment for objects written to one store: "photos", "photos2", "attachments". */
export function keyPrefixFor(ref: BlobStoreRef): string {
  return `${POOL_PREFIX[ref.pool]}${ref.index > 1 ? ref.index : ""}`;
}

/** Matches the first segment of every key this app mints. */
const KEY_HEAD = /^([a-z]+?)(\d?)\//;

/**
 * The store a key was addressed to. Keys minted before pools existed (and every
 * key with an unknown prefix) resolve to the original store, primary#1 — the
 * same answer the storage layer always gave for them.
 */
export function storeRefForKey(key: string): BlobStoreRef {
  const m = KEY_HEAD.exec(key);
  if (!m) return { pool: "primary", index: 1 };
  const pool = PREFIX_POOL[m[1]];
  if (!pool) return { pool: "primary", index: 1 };
  const index = m[2] ? Number(m[2]) : 1;
  return { pool, index: index >= 1 ? index : 1 };
}

/** The pool a key belongs to (the legacy "which store" question). */
export function poolForKey(key: string): BlobPool {
  return storeRefForKey(key).pool;
}

/**
 * Which pool a NEW upload of this kind belongs in. The songs pool is never
 * chosen here — it is opt-in per upload and gated by a capability (see
 * lib/uploads.ts authorizeUploadStore).
 */
export function poolForKind(kind: string): Exclude<BlobPool, "songs" | "primary"> {
  switch (kind) {
    case "photo":
    case "sticker":
    case "gif":
    case "avatar":
      return "photos";
    case "video":
    case "video_message":
      return "videos";
    case "voice":
    case "audio":
      return "audio";
    default:
      return "files";
  }
}

const KEY_KIND = /^[a-z]+?\d?\/([a-z_]+)\//;

/**
 * The kind folder of a key ("photo", "avatar", "audio" …) whatever store it
 * was minted for: `attachments/avatar/…` and `photos2/avatar/…` both answer
 * "avatar". Null for keys that are not in the app's shape.
 */
export function objectKeyKind(key: string): string | null {
  const m = KEY_KIND.exec(key);
  return m ? m[1] : null;
}

/** Avatars are public by design (see canReadObjectKey) — in every store. */
export function isAvatarKey(key: string): boolean {
  return objectKeyKind(key) === "avatar";
}

/** Every key prefix a pool can mint, for callers that match keys by regex. */
export function keyPrefixesFor(pool: BlobPool): string[] {
  const out: string[] = [];
  for (let index = 1; index <= MAX_STORES_PER_POOL; index++) out.push(keyPrefixFor({ pool, index }));
  return out;
}

/**
 * A regex source that matches the first segment of any key the app mints,
 * e.g. `(?:attachments|songs|photos|videos|audio|files)\d?`. Kept here so
 * the two places that parse kinds and uploaders out of keys cannot drift from
 * the prefixes the writer uses.
 */
export const KEY_PREFIX_PATTERN = `(?:${Object.values(POOL_PREFIX).join("|")})\\d?`;
