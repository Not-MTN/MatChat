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
 * numeric order; a gap in the numbering is skipped, not fatal. The spelling
 * Vercel's own dashboard produces for a second store — a prefix, so
 * `VIDEOS2_BLOB_STORE_ID` rather than a suffix — is accepted as the same thing.
 *
 * ── TWO WAYS TO HOLD A STORE ─────────────────────────────────────────────────
 * A store is configured by EITHER of:
 *   • a read-write token, `<POOL>_BLOB_READ_WRITE_TOKEN[_n]` — the long-lived
 *     secret stores used to be connected with; or
 *   • its store id, `<POOL>_BLOB_STORE_ID[_n]`, paired with the OIDC token the
 *     Vercel runtime issues to every function invocation. This is what
 *     "Connect Project" sets up today: the dashboard adds `…_STORE_ID` and
 *     `…_WEBHOOK_PUBLIC_KEY` and no token at all. The OIDC token is never read
 *     here — the SDK takes it from the request context per call — so a store id
 *     only counts where that runtime exists (on Vercel, or after
 *     `vercel env pull` put a development token in the environment).
 * Either form addresses exactly one store: the SDK gives an explicit `token`
 * priority over OIDC, and an explicit `storeId` picks the store for OIDC.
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

/**
 * The names under which one setting of one store may appear, most canonical
 * first. A second-or-later member also answers to the prefix spelling the
 * Vercel dashboard generates when a store is created with the environment
 * prefix `VIDEOS2_BLOB`: `VIDEOS2_BLOB_STORE_ID` for `VIDEOS_BLOB_STORE_ID_2`.
 * The primary pool has no prefix of its own, so it has no alias.
 */
export function blobEnvNames(ref: BlobStoreRef, kind: BlobEnvKind): string[] {
  const names = [blobEnvName(ref, kind)];
  if (ref.index > 1 && POOL_ENV[ref.pool]) {
    names.push(`${POOL_ENV[ref.pool].replace(/_$/, "")}${ref.index}_BLOB_${kind}`);
  }
  return names;
}

function envLookup(ref: BlobStoreRef, kind: BlobEnvKind): { name: string; value: string } | null {
  for (const name of blobEnvNames(ref, kind)) {
    const v = process.env[name]?.trim();
    if (v) return { name, value: v };
  }
  return null;
}

function envValue(ref: BlobStoreRef, kind: BlobEnvKind): string | null {
  return envLookup(ref, kind)?.value ?? null;
}

/** The read-write token of one store, or null when it has none (it may still be reachable over OIDC). */
export function storeToken(ref: BlobStoreRef): string | null {
  return envValue(ref, "READ_WRITE_TOKEN");
}

/**
 * How the SDK is pointed at one store — spread into the options of every
 * `@vercel/blob` call. A read-write token when the store has one; otherwise its
 * id, which the SDK pairs with the runtime's OIDC token. Null means the store
 * is not configured at all.
 */
export type BlobAuth = { token: string; storeId?: undefined } | { storeId: string; token?: undefined };

/**
 * Whether an OIDC token can exist here. On Vercel every function invocation
 * carries one (the SDK reads it from the request context); off Vercel only a
 * development token pulled into the environment does. A store id without
 * either is a store this process cannot reach, and it is better left out of
 * the pool than tried and failed on every upload.
 */
function oidcRuntime(): boolean {
  return !!process.env.VERCEL || !!process.env.VERCEL_OIDC_TOKEN?.trim();
}

export function storeAuth(ref: BlobStoreRef): BlobAuth | null {
  const token = storeToken(ref);
  if (token) return { token };
  const id = envValue(ref, "STORE_ID");
  if (id && oidcRuntime()) return { storeId: normalizeStoreId(id) };
  return null;
}

/**
 * The options that make ONE SDK call address ONE store: the token for a
 * token-held store; the id PLUS this invocation's OIDC token for an id-held
 * one. The OIDC token is passed explicitly rather than left for the SDK to
 * find, because the SDK, when it finds none, quietly falls back to
 * `BLOB_READ_WRITE_TOKEN` — and a `videos/…` object would land in the primary
 * store while the ledger charged it to videos#1. Better to fail this store
 * loudly and let the overflow chain move on.
 */
export type BlobCallAuth = { token: string; storeId?: undefined; oidcToken?: undefined } | { storeId: string; oidcToken: string; token?: undefined };

export class BlobCredentialError extends Error {
  constructor(storeId: string) {
    super(
      `Vercel Blob store "${storeId}" is held by its id, but this invocation has no OIDC token to sign with. ` +
        `On Vercel, enable Project → Settings → Security → "Secure Backend Access with OIDC Federation" and redeploy; ` +
        `locally, run \`vercel env pull\` (or set the store's read-write token instead).`
    );
    this.name = "BlobCredentialError";
  }
}

/**
 * The OIDC token of the current invocation, found the way `@vercel/oidc` finds
 * it: the `x-vercel-oidc-token` header the Vercel runtime attaches to the
 * request context, else the development token `vercel env pull` writes.
 */
export function currentOidcToken(): string | null {
  type RequestContext = { get?: () => { headers?: Record<string, string | undefined> } | undefined } | undefined;
  const ctx = (globalThis as unknown as Record<symbol, RequestContext>)[Symbol.for("@vercel/request-context")];
  const fromHeader = ctx?.get?.()?.headers?.["x-vercel-oidc-token"]?.trim();
  return fromHeader || process.env.VERCEL_OIDC_TOKEN?.trim() || null;
}

export function blobCallAuth(auth: BlobAuth): BlobCallAuth {
  if (auth.storeId === undefined) return { token: auth.token };
  const oidcToken = currentOidcToken();
  if (!oidcToken) throw new BlobCredentialError(auth.storeId);
  return { storeId: auth.storeId, oidcToken };
}

/** Which credential a configured store is held by (for diagnostics). */
export function storeAuthKind(ref: BlobStoreRef): "token" | "oidc" | null {
  const auth = storeAuth(ref);
  return auth ? (auth.token ? "token" : "oidc") : null;
}

/** The environment variable that made this store configured, or null. */
export function storeEnvSource(ref: BlobStoreRef): string | null {
  const auth = storeAuth(ref);
  if (!auth) return null;
  return envLookup(ref, auth.token ? "READ_WRITE_TOKEN" : "STORE_ID")?.name ?? null;
}

/** `store_abc123` and `abc123` name the same store; URLs and headers use the bare form. */
export function normalizeStoreId(id: string): string {
  const v = id.trim();
  return v.startsWith("store_") ? v.slice("store_".length) : v;
}

/**
 * The id of a configured store as Vercel's URLs and headers spell it: parsed
 * from the read-write token (its 4th `_` segment, the same rule the SDK uses)
 * or taken from `…_STORE_ID`. Null when the store is not configured, or its
 * token is of a shape that does not carry the id and no `…_STORE_ID` is set.
 */
export function storePublicId(ref: BlobStoreRef): string | null {
  const auth = storeAuth(ref);
  if (!auth) return null;
  if (auth.storeId) return auth.storeId;
  const fromToken = auth.token?.split("_")[3]?.trim() ?? "";
  if (fromToken) return normalizeStoreId(fromToken);
  const env = envValue(ref, "STORE_ID");
  return env ? normalizeStoreId(env) : null;
}

/** Operator-declared access mode of one store, or null to auto-detect. */
export function storeAccessEnv(ref: BlobStoreRef): "public" | "private" | null {
  const v = (envValue(ref, "ACCESS") ?? "").toLowerCase();
  return v === "public" || v === "private" ? v : null;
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
    if (storeAuth(ref)) out.push(ref);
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
