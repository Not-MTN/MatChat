/**
 * Object-storage abstraction for message attachments and profile photos.
 *
 * The rule that keeps the database lean is unchanged: **file bytes never live in
 * a message row.** Each attachment is a tiny metadata row; its content lives in
 * an object store, addressed by a key.
 *
 * ── Backend precedence ──────────────────────────────────────────────────────
 * The store is chosen automatically, most-capable first, so the feature works
 * in every environment without configuration and upgrades to real object
 * storage the moment it is available:
 *
 *   1. **S3-compatible** (AWS S3, Cloudflare R2, MinIO, Supabase) — when the
 *      STORAGE_* variables are set. R2/MinIO only need a custom endpoint.
 *   2. **Vercel Blob** — when BLOB_READ_WRITE_TOKEN is set. One click in the
 *      Vercel dashboard, no code changes. Both public and private stores are
 *      supported: the access mode is auto-detected on the first upload (or set
 *      explicitly with BLOB_ACCESS=public|private). Private blobs are never
 *      handed straight to the browser — they are fetched server-side with the
 *      store token and streamed back through the authenticated /api/files
 *      route, so chat-participant authorization still applies per request.
 *   3. **Local filesystem** (dev / demo) — a folder on disk, served back
 *      through GET /api/files/… (authenticated). Only chosen when the disk is
 *      actually writable: serverless filesystems are read-only, and even the
 *      writable /tmp is discarded between invocations, so writing there would
 *      produce uploads that 500 on save or 404 on reload.
 *   4. **Postgres `file_objects`** — the zero-config fallback. Bytes live in
 *      the same database the app already uses, so attachments work out of the
 *      box on a serverless host with no storage account connected. Capped at
 *      DB_OBJECT_LIMIT bytes per file; connect 1. or 2. to lift that cap.
 *
 * Force a specific backend with STORAGE_BACKEND=s3|blob|local|db.
 *
 * Configure production on Vercel with either:
 *
 *   BLOB_READ_WRITE_TOKEN        = <from Vercel → Storage → Blob>
 *   BLOB_ACCESS                  = optional: public|private (default: auto-detect)
 *   BLOB_STORE_ID                = optional: needed only if the token has no store id
 *
 * or
 *
 *   STORAGE_ACCESS_KEY_ID      = <your access key id>
 *   STORAGE_SECRET_ACCESS_KEY  = <your secret access key>
 *   STORAGE_BUCKET             = matchat-attachments
 *   STORAGE_ENDPOINT           = (R2/MinIO only) https://<account>.r2.cloudflarestorage.com
 *   STORAGE_REGION             = auto (default us-east-1)
 *   STORAGE_PUBLIC_URL         = optional public base URL for the bucket
 *   STORAGE_FORCE_PATH_STYLE   = true for MinIO
 *
 * Two Vercel Blob stores may be connected at once:
 *
 *   BLOB_READ_WRITE_TOKEN       = the original "blob" store — every chat
 *                                 attachment, voice note, avatar, and every
 *                                 song that already exists
 *   SONGS_BLOB_READ_WRITE_TOKEN = the "songs" store — NEW catalog audio and
 *                                 album covers only (SONGS_BLOB_ACCESS pairs
 *                                 with BLOB_ACCESS for that store)
 *
 * A key's first segment names its home: "songs/…" objects live in the songs
 * store, everything else ("attachments/…") in the original one. That single
 * rule routes writes, reads, deletes and URL minting — which is what lets new
 * songs move to a second store while every existing URL keeps working
 * untouched. With the songs token unset the app behaves exactly as before.
 */

// Type-only: erased at runtime, so the SDK stays a lazy server-side import.
import { increment, logger } from "@/lib/log";
import type {
  DeleteCommandOptions,
  GetBlobResult,
  GetCommandOptions,
  PutBlobResult,
  PutCommandOptions,
} from "@vercel/blob";

/** Which backend a key was written to. */
export type StorageBackend = "s3" | "blob" | "local" | "db";

/**
 * Per-file ceiling for the Postgres fallback store. Serverless platforms cap
 * the request body at ~4.5 MB (Vercel), so anything larger never reaches us
 * anyway; keeping this just under that turns a confusing platform error into a
 * clear "connect object storage" message.
 */
export const DB_OBJECT_LIMIT = 4 * 1024 * 1024;

type S3Config = {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  publicUrl?: string;
};

function readS3Config(): S3Config | null {
  const bucket = process.env.STORAGE_BUCKET;
  const accessKeyId = process.env.STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = process.env.STORAGE_SECRET_ACCESS_KEY;
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    region: process.env.STORAGE_REGION || "us-east-1",
    endpoint: process.env.STORAGE_ENDPOINT || undefined,
    forcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE === "true",
    publicUrl: process.env.STORAGE_PUBLIC_URL || undefined,
  };
}

function readBlobToken(): string | null {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  return token && token.trim() ? token.trim() : null;
}

function readSongsBlobToken(): string | null {
  const token = process.env.SONGS_BLOB_READ_WRITE_TOKEN;
  return token && token.trim() ? token.trim() : null;
}

/** True when the second Vercel Blob store for the song catalog is configured. */
export function songsBlobConfigured(): boolean {
  return readSongsBlobToken() !== null;
}

/** The two Vercel Blob stores an object key can belong to. */
export type BlobStoreId = "primary" | "songs";

/** Key prefix that marks an object as belonging to the songs store. */
export const SONGS_KEY_PREFIX = "songs/";

/**
 * Which store a key belongs to. The prefix is the routing rule for the whole
 * storage layer — read, write, delete, URL minting — so a key alone answers
 * "where do these bytes live?" without a database lookup. Every key written
 * before the songs store existed (and every chat attachment, forever) stays
 * in the original store, byte for byte.
 */
export function storeForKey(key: string): BlobStoreId {
  return key.startsWith(SONGS_KEY_PREFIX) ? "songs" : "primary";
}

/** The read-write token that owns the store a key belongs to. */
export function blobTokenFor(key: string): string | null {
  return storeForKey(key) === "songs" ? readSongsBlobToken() : readBlobToken();
}

function blobApiBase(): string {
  return (process.env.BLOB_API_URL || "https://blob.vercel-storage.com").replace(/\/$/, "");
}

/*
 * Vercel Blob access mode.
 *
 * Vercel stores are created public or private; every SDK call must state the
 * matching mode or the API rejects it outright (the exact production failure:
 * "Cannot use public access on a private store"). The mode is not encoded in
 * the token, so we resolve it once per process: BLOB_ACCESS wins, otherwise the
 * first successful SDK call (write or read) pins it. A public attempt on a
 * private store is rejected with a specific 400, which we use as the signal to
 * retry with the other mode instead of failing the upload (and eventually
 * falling back to the 4 MB Postgres store for no good reason).
 */
type BlobAccess = "public" | "private";

/**
 * One pinned mode per store: the two stores were created independently, so
 * the songs store can be public while the original is private (or vice
 * versa), and a probe that settled one must never leak into the other.
 */
const blobAccessCache: Record<BlobStoreId, BlobAccess | null> = { primary: null, songs: null };

function readBlobAccessEnv(store: BlobStoreId): BlobAccess | null {
  const raw = store === "songs" ? process.env.SONGS_BLOB_ACCESS : process.env.BLOB_ACCESS;
  const v = (raw || "").trim().toLowerCase();
  return v === "public" || v === "private" ? v : null;
}

/** Access mode considered correct right now (env override always wins). */
function knownBlobAccess(store: BlobStoreId): BlobAccess | null {
  return readBlobAccessEnv(store) ?? blobAccessCache[store];
}

/** Whether an SDK error is the store access-mode mismatch we can probe around. */
function isBlobAccessMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /(?:public|private) access on a (?:private|public) store/i.test(msg) ||
    /store is configured with (?:private|public) access/i.test(msg)
  );
}

/**
 * The store id is the 4th '_'-segment of the read-write token — the same
 * parsing the official @vercel/blob client uses. BLOB_STORE_ID (set
 * automatically by Vercel when a store is connected) is the fallback.
 */
function blobStoreId(token: string, store: BlobStoreId): string {
  let id = token.split("_")[3]?.trim() ?? "";
  if (id.startsWith("store_")) id = id.slice(6);
  if (id) return id;
  const raw = store === "songs" ? process.env.SONGS_BLOB_STORE_ID : process.env.BLOB_STORE_ID;
  const env = (raw || "").trim();
  return env.startsWith("store_") ? env.slice(6) : env;
}

/** The real object URL on Vercel's CDN (private URLs need a bearer token). */
function blobStorageUrl(key: string, access: BlobAccess, store: BlobStoreId): string {
  const token = store === "songs" ? readSongsBlobToken() : readBlobToken();
  const storeId = token ? blobStoreId(token, store) : "";
  if (storeId) return `https://${storeId}.${access}.blob.vercel-storage.com/${key}`;
  return `${blobApiBase()}/${key}`;
}

/**
 * Local backend root directory.
 *
 * ── WHY EVERY fs CALL BELOW CARRIES `/*turbopackIgnore: true*\/` ─────────────
 * The root depends on STORAGE_UPLOAD_DIR, so no bundler can prove these paths
 * land inside any particular folder. Turbopack's response to an fs access it
 * cannot scope is to trace THE WHOLE PROJECT into the function output — which is
 * how 404 of this repo's 421 tracked files (docs, e2e specs, dev scripts, demo
 * audio, raw .ts source; ~15 MB) ended up copied into every serverless function.
 * Unlike app/api/migrate, this path cannot be rewritten as a literal: the whole
 * point is that an operator may aim it at /tmp.
 *
 * Suppressing the trace is safe and changes nothing at runtime, because there is
 * nothing in the deployment to trace: `.data/` is gitignored, is created by
 * mkdir at first write, and never ships. On Vercel the local backend is skipped
 * entirely unless STORAGE_UPLOAD_DIR is set on purpose (see probeLocalUsable).
 *
 * Keep the comment on any new fs call that takes a localRoot()/localPathOf()
 * value, or the whole-project trace comes back.
 */
function localRoot(): string {
  return process.env.STORAGE_UPLOAD_DIR || process.cwd() + "/.data/uploads";
}

function extFor(mime: string | null, fallback = "bin"): string {
  if (!mime) return fallback;
  const table: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/heic": "heic",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/webm": "weba",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/aac": "aac",
    "audio/flac": "flac",
    "application/pdf": "pdf",
  };
  const fromSub = mime.split("/")[1]?.split(";")[0].toLowerCase();
  return table[mime] || table[mime.toLowerCase()] || (fromSub ? fromSub.replace(/[^a-z0-9.]/g, "") : fallback) || fallback;
}

/**
 * Build a unique object key for an upload. The mime type lets us choose a sane
 * extension; kind is only used as a folder hint, never as an authority.
 *
 * When `uploaderId` is supplied the key embeds it as a path segment. That is
 * what lets GET /api/files authorize a file the uploader has not attached to a
 * message yet (between the upload response and the send there is no attachment
 * row to check against, and it must still be their own file and nobody else's).
 * The id is never trusted from the client — it comes from the server session.
 */
export function newObjectKey(
  mime: string,
  kind?: string,
  uploaderId?: string,
  store: BlobStoreId = "primary"
): string {
  const folder = kind && /^[a-z_]+$/.test(kind) ? kind : "document";
  const id = crypto.randomUUID();
  const owner = uploaderId && /^[0-9a-f-]{36}$/i.test(uploaderId) ? `${uploaderId.toLowerCase()}/` : "";
  const prefix = store === "songs" ? "songs" : "attachments";
  return `${prefix}/${folder}/${owner}${id}.${extFor(mime)}`;
}

/**
 * The uploader encoded in a key by newObjectKey, or null for keys written
 * before that was introduced (those are authorized purely by attachment
 * ownership; see the /api/files route). Both key shapes count: a songs-store
 * key must still resolve its uploader, or the uploader-only read rule that
 * lets an admin preview a fresh song before the catalog row exists stops
 * applying to it.
 */
export function objectKeyUploader(key: string): string | null {
  const m = /^(?:attachments|songs)\/[a-z_]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//.exec(key);
  return m ? m[1] : null;
}

/** Whether a key looks like one of ours (no traversal / path surprises). */
export function isValidObjectKey(key: string): boolean {
  return typeof key === "string" && /^[a-z0-9/._-]+$/.test(key) && !key.includes("..");
}

/* ── Backend selection ─────────────────────────────────────────────────────── */

/** The preferred backend for this process (resolved on first call, then cached). */
let backendCache: Promise<StorageBackend> | null = null;
let localUsableProbe: Promise<boolean> | null = null;
let dbStorageReady: Promise<void> | null = null;

type ObjectWrite = {
  key: string;
  body: Uint8Array;
  contentType: string;
};

function readForcedBackend(): StorageBackend | null {
  const forced = (process.env.STORAGE_BACKEND || "").trim().toLowerCase();
  return forced === "s3" || forced === "blob" || forced === "local" || forced === "db"
    ? forced
    : null;
}

/**
 * Whether the local backend can be used at all. Probed once per process and
 * cached: serverless containers have a read-only filesystem, and even a
 * writable /tmp is per-invocation, so files written there would vanish.
 *
 * An explicit STORAGE_UPLOAD_DIR is honoured anywhere (that is how you opt into
 * /tmp on purpose); without one, a known-serverless host skips local storage.
 */
function probeLocalUsable(): Promise<boolean> {
  if (!localUsableProbe) {
    localUsableProbe = (async () => {
      if (!process.env.STORAGE_UPLOAD_DIR && process.env.VERCEL) return false;
      const probe = (async () => {
        try {
          const fs = await import("node:fs/promises");
          const root = localRoot();
          await fs.mkdir(/*turbopackIgnore: true*/ root, { recursive: true });
          const marker = `${root}/.write-probe-${crypto.randomUUID()}`;
          await fs.writeFile(/*turbopackIgnore: true*/ marker, "ok");
          await fs.rm(/*turbopackIgnore: true*/ marker, { force: true });
          return true;
        } catch (err) {
          logger.warn("local upload directory is not writable — falling back to the next backend", {
                      code: "storage_fs_unwritable",
                      error: err,
                    });
          return false;
        }
      })();
      // A wedged filesystem must never hold an upload open: after a beat, treat
      // the disk as unavailable and fall through to the database backend.
      return Promise.race([
        probe,
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 1500);
          // Never hold the process (or a serverless invocation) open for this.
          timer.unref?.();
        }),
      ]);
    })();
  }
  return localUsableProbe!;
}

async function writeBackends(): Promise<StorageBackend[]> {
  const forced = readForcedBackend();
  if (forced) return [forced];

  const backends: StorageBackend[] = [];
  if (readS3Config()) backends.push("s3");
  if (readBlobToken()) backends.push("blob");
  if (await probeLocalUsable()) backends.push("local");
  backends.push("db");
  return backends;
}

/**
 * Reads and deletes must tolerate that an object may have been written to a
 * lower-priority fallback because the preferred backend was misconfigured or
 * temporarily down. Trying local/db first also keeps old `/api/files/...` URLs
 * working after a later deployment connects Blob or S3.
 *
 * A songs key checks the songs store first — that is where a new catalog
 * upload was told to go — and, because a songs write can fall back into the
 * primary chain when the songs store is down, reads of a songs key keep
 * walking the full primary chain after the songs store misses. Every other
 * key takes exactly the chain this function always returned, so a chat-media
 * read pays nothing for the second store.
 *
 * A FORCED `blob` backend means "the Blob family, not db/local/S3"; for a
 * songs key that resolves to the songs store when it is configured.
 */
function readBackendsForKey(key: string): (StorageBackend | "songs-blob")[] {
  const forced = readForcedBackend();
  if (forced) {
    if (forced === "blob" && storeForKey(key) === "songs" && readSongsBlobToken()) {
      return ["songs-blob"];
    }
    return [forced];
  }

  const backends: (StorageBackend | "songs-blob")[] = [];
  if (storeForKey(key) === "songs" && readSongsBlobToken()) backends.push("songs-blob");
  backends.push("local", "db");
  if (readS3Config()) backends.push("s3");
  if (readBlobToken()) backends.push("blob");
  return backends;
}

/**
 * Test-only: forget the cached backend/writability probes so a suite can drive
 * the selection logic with different environment variables in one process.
 * Production never calls this — the environment is fixed at boot.
 */
export function __resetStorageCache(): void {
  backendCache = null;
  localUsableProbe = null;
  dbStorageReady = null;
  blobAccessCache.primary = null;
  blobAccessCache.songs = null;
}

export function activeBackend(): Promise<StorageBackend> {
  if (!backendCache) {
    backendCache = (async () => (await writeBackends())[0] ?? "db")();
  }
  return backendCache;
}

/**
 * The effective per-file size ceiling, so callers can reject oversized uploads
 * with a useful message instead of a platform-level body-size error.
 */
export async function maxObjectBytes(fallback: number): Promise<number> {
  return (await activeBackend()) === "db" ? Math.min(fallback, DB_OBJECT_LIMIT) : fallback;
}

/* ── Public API ────────────────────────────────────────────────────────────── */

export type PutResult = {
  /** The backend the bytes were written to. */
  backend: StorageBackend;
  /** Browser-loadable URL for this key (absolute for remote stores). */
  url: string;
};

/** Thrown when a file is too big for the active backend. */
export class ObjectTooLargeError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`File exceeds the ${Math.round(limit / 1024 / 1024)} MB limit of the active storage backend`);
    this.name = "ObjectTooLargeError";
    this.limit = limit;
  }
}

/** Persist an object. Returns the backend used and a browser-loadable URL. */
export async function putObject(opts: ObjectWrite & { store?: BlobStoreId }): Promise<PutResult> {
  if (!isValidObjectKey(opts.key)) throw new Error("Invalid object key");

  const forced = readForcedBackend();
  // The caller's intent wins; when it is silent the key's own prefix decides
  // (the proxied path writes with the intent's key and no store argument).
  const wanted = opts.store ?? storeForKey(opts.key);
  const failures: string[] = [];
  const backends: (StorageBackend | "songs-blob")[] = [];
  if (forced) {
    backends.push(forced === "blob" && wanted === "songs" && readSongsBlobToken() ? "songs-blob" : forced);
  } else {
    // A write addressed to the songs store checks that store FIRST, then falls
    // through to the normal chain — the same "the chain, not the first
    // backend, owns the answer" rule as everywhere else in this file.
    if (wanted === "songs" && readSongsBlobToken()) backends.push("songs-blob");
    for (const backend of await writeBackends()) backends.push(backend);
  }

  for (const backend of backends) {
    try {
      if (backend === "songs-blob") {
        const url = await putBlob(opts, "songs");
        return { backend: "blob", url };
      }
      return await putObjectToBackend(backend, opts);
    } catch (err) {
      if (err instanceof ObjectTooLargeError) throw err;
      if (forced) throw err;
      // The chain, not just the top message: a wrapped driver error would
      // otherwise report a useless "Failed query: insert into ..." and hide
      // the reason the backend actually rejected the write.
      failures.push(`${backend}: ${errorChainText(err)}`);
      increment(`storage.write_fallback:${backend}`);
      logger.warn(`${backend} write failed — trying the next backend`, { code: "storage_write_fallback", error: err });
    }
  }

  throw new Error(failures.length ? failures.join(" | ") : "No storage backend is available");
}

/** A stored object's bytes, or null when it cannot be found. */
export type StoredObject = { body: Uint8Array; contentType: string };

export async function getObject(key: string): Promise<StoredObject | null> {
  if (!isValidObjectKey(key)) return null;

  const forced = readForcedBackend();
  for (const backend of readBackendsForKey(key)) {
    try {
      // "songs-blob" is the blob backend talking to the songs store: getBlob
      // picks the token from the key's prefix, so the dispatch is the same.
      const found = await getObjectFromBackend(backend === "songs-blob" ? "blob" : backend, key);
      if (found) return found;
    } catch (err) {
      if (forced) {
        logger.error("storage read failed", err, { code: "storage_read_failed", key });
        return null;
      }
      logger.warn(`${backend} read failed — trying the next backend`, { code: "storage_read_fallback", error: err });
    }
  }
  return null;
}

export type ObjectSlice = {
  /** Total stored length, so the caller can build a correct Content-Range. */
  total: number;
  contentType: string;
  /** The requested bytes — and ONLY the requested bytes. */
  body: Uint8Array;
};

/**
 * Read a byte range of a stored object WITHOUT transferring the whole object.
 *
 * This exists because of what it costs, not because it is tidier. Audio players
 * do not fetch a track once: they open it, ask for the head, then issue a fresh
 * byte-range request every time the listener seeks. `getObject` answers each of
 * those by pulling the ENTIRE row out of the database and slicing it in memory,
 * so a 2 MB song that is played once and seeked five times moves about 12 MB
 * across the wire to deliver 2 MB of audio. On a hosted Postgres that bills
 * public network transfer, that is the difference between a library that costs
 * nothing and one that exhausts its monthly allowance and switches the database
 * off.
 *
 * So the range is pushed down to the backend instead:
 *   • Postgres — `substring(data from … for …)`, which makes the server hand
 *     back just that slice. `octet_length(data)` gives the total for the
 *     Content-Range without ever moving the bytes.
 *   • local disk — a positioned read of `length` bytes, not a whole-file read.
 *   • S3-compatible — the same range the browser asked for, forwarded upstream.
 *   • Vercel Blob — the SDK's `get` has no range form, so this one backend falls
 *     back to a full read. It is not the metered path; correctness wins.
 *
 * `length === null` means "to the end of the object".
 */
export async function getObjectSlice(
  key: string,
  start: number,
  length: number | null
): Promise<ObjectSlice | null> {
  if (!isValidObjectKey(key)) return null;
  if (!Number.isFinite(start) || start < 0) return null;

  const forced = readForcedBackend();
  for (const backend of readBackendsForKey(key)) {
    try {
      const found = await getSliceFromBackend(
        backend === "songs-blob" ? "blob" : backend,
        key,
        start,
        length
      );
      if (found) return found;
    } catch (err) {
      if (forced) {
        logger.error("storage slice read failed", err, { code: "storage_slice_failed", key });
        return null;
      }
      logger.warn(`${backend} slice read failed — trying the next backend`, {
        code: "storage_slice_fallback",
        error: err,
      });
    }
  }
  return null;
}

/**
 * drizzle/pg and pglite disagree on whether execute() hands back a result
 * object or a bare array (the same liberal read lib/music/queries.ts uses).
 */
function rowsOf(res: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(res)) return res as Array<Record<string, unknown>>;
  const maybe = (res as { rows?: unknown })?.rows;
  return Array.isArray(maybe) ? (maybe as Array<Record<string, unknown>>) : [];
}

async function getSliceFromBackend(
  keyBackend: StorageBackend,
  key: string,
  start: number,
  length: number | null
): Promise<ObjectSlice | null> {
  switch (keyBackend) {
    case "db": {
      try {
        const { db } = await import("./db");
        const { sql } = await import("drizzle-orm");
        // Postgres `substring` is 1-based, hence start + 1. A start past the end
        // yields an empty string rather than an error, which is exactly the
        // signal the caller needs in order to answer 416.
        const forLen = length === null ? sql`octet_length("data")` : sql`${length}`;
        const rows = rowsOf(
          await db.execute(sql`
            SELECT "content_type" AS content_type,
                   octet_length("data") AS total,
                   substring("data" FROM ${start + 1} FOR ${forLen}) AS chunk
            FROM "file_objects"
            WHERE "key" = ${key}
            LIMIT 1
          `)
        );
        const row = rows[0];
        if (!row) return null;
        const chunk = row.chunk;
        const body = chunk instanceof Uint8Array ? chunk : new Uint8Array(0);
        return {
          total: Number(row.total) || 0,
          contentType: String(row.content_type ?? contentTypeForKey(key)),
          body,
        };
      } catch (err) {
        if (isMissingFileObjectsTableError(err)) return null;
        throw err;
      }
    }
    case "local": {
      const fs = await import("node:fs/promises");
      const abs = localPathOf(key);
      if (!abs.startsWith(localRoot() + "/")) return null;
      let fh: import("node:fs/promises").FileHandle | null = null;
      try {
        fh = await fs.open(/*turbopackIgnore: true*/ abs, "r");
        const stat = await fh.stat();
        const total = stat.size;
        const avail = Math.max(0, total - start);
        const want = length === null ? avail : Math.max(0, Math.min(length, avail));
        const buf = Buffer.alloc(want);
        if (want > 0) await fh.read(buf, 0, want, start);
        return { total, contentType: contentTypeForKey(key), body: new Uint8Array(buf) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ENOENT|no such file/i.test(msg)) return null;
        throw err;
      } finally {
        await fh?.close();
      }
    }
    case "s3": {
      const cfg = readS3Config();
      if (!cfg) throw new Error("S3 storage is not configured");
      const { HeadObjectCommand, GetObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
      const client = new S3Client(s3ClientArgs(cfg));
      const bucket = cfg.bucket;
      let total: number;
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        total = head.ContentLength ?? 0;
      } catch {
        return null;
      }
      const end = length === null ? Math.max(0, total - 1) : Math.min(total - 1, start + length - 1);
      if (end < start) {
        return { total, contentType: contentTypeForKey(key), body: new Uint8Array(0) };
      }
      const got = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${start}-${end}` })
      );
      const stream = got.Body;
      if (!stream) return { total, contentType: contentTypeForKey(key), body: new Uint8Array(0) };
      const bytes = await stream.transformToByteArray();
      return { total, contentType: contentTypeForKey(key), body: bytes };
    }
    case "blob": {
      // No range form on the SDK's get(): full read, then slice. See the note
      // on getObjectSlice — this is the one backend that cannot push down.
      const found = await getBlob(key);
      if (!found) return null;
      const total = found.body.byteLength;
      const avail = Math.max(0, total - start);
      const want = length === null ? avail : Math.max(0, Math.min(length, avail));
      return {
        total,
        contentType: found.contentType,
        body: found.body.subarray(start, start + want),
      };
    }
  }
}

/**
 * Resolve a browser-loadable URL for a stored key. Remote backends get an
 * absolute URL; local and database objects are streamed back through the
 * authenticated /api/files route.
 *
 * A songs key is addressed to the songs store when that store is configured —
 * the minted URL is only correct if it was built against the store the bytes
 * actually went to. With the songs token unset the key is addressed exactly
 * like any other (the fallback chain is where the bytes live then).
 */
export function objectUrl(key: string): string {
  const forced = readForcedBackend();
  if (forced) return objectUrlForBackend(key, forced);
  if (readS3Config()) return objectUrlForBackend(key, "s3");
  if (storeForKey(key) === "songs" && readSongsBlobToken()) return objectUrlForBackend(key, "blob");
  if (readBlobToken()) return objectUrlForBackend(key, "blob");
  return objectUrlForBackend(key, "db");
}

/** Best-effort deletion (used when a message is deleted, or an upload is orphaned). */
export async function deleteObject(key: string): Promise<void> {
  if (!isValidObjectKey(key)) return;

  const forced = readForcedBackend();
  for (const backend of readBackendsForKey(key)) {
    try {
      await deleteObjectFromBackend(backend === "songs-blob" ? "blob" : backend, key);
    } catch (err) {
      if (forced) break;
      logger.warn(`${backend} delete failed — trying the next backend`, { code: "storage_delete_fallback", error: err });
    }
  }
}

async function putObjectToBackend(backend: StorageBackend, opts: ObjectWrite): Promise<PutResult> {
  switch (backend) {
    case "s3": {
      const s3 = readS3Config();
      if (!s3) throw new Error("S3 storage is not configured");
      await putS3(s3, opts);
      return { backend, url: objectUrlForBackend(opts.key, backend) };
    }
    case "blob": {
      // The primary store: this entry of the chain is reached for keys that
      // are not songs objects (or as a fallback for songs keys whose songs
      // store was unavailable at write time).
      const url = await putBlob(opts, "primary");
      return { backend, url };
    }
    case "local": {
      await putLocal(opts);
      return { backend, url: objectUrlForBackend(opts.key, backend) };
    }
    case "db": {
      if (opts.body.byteLength > DB_OBJECT_LIMIT) throw new ObjectTooLargeError(DB_OBJECT_LIMIT);
      await putDb(opts);
      return { backend, url: objectUrlForBackend(opts.key, backend) };
    }
  }
}

async function getObjectFromBackend(keyBackend: StorageBackend, key: string): Promise<StoredObject | null> {
  switch (keyBackend) {
    case "local": {
      const fs = await import("node:fs/promises");
      const abs = localPathOf(key);
      if (!abs.startsWith(localRoot() + "/")) return null;
      try {
        const data = await fs.readFile(/*turbopackIgnore: true*/ abs);
        return { body: new Uint8Array(data), contentType: contentTypeForKey(key) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ENOENT|no such file/i.test(msg)) return null;
        throw err;
      }
    }
    case "db": {
      try {
        const { db } = await import("./db");
        const { fileObjects } = await import("@/db/schema");
        const { eq } = await import("drizzle-orm");
        const rows = await db.select().from(fileObjects).where(eq(fileObjects.key, key)).limit(1);
        const row = rows[0];
        if (!row) return null;
        return { body: row.data, contentType: row.contentType };
      } catch (err) {
        if (isMissingFileObjectsTableError(err)) return null;
        throw err;
      }
    }
    case "s3": {
      const res = await fetch(objectUrlForBackend(key, keyBackend), { cache: "no-store" });
      if (!res.ok) return null;
      return { body: new Uint8Array(await res.arrayBuffer()), contentType: contentTypeForKey(key) };
    }
    case "blob":
      return getBlob(key);
  }
}

function objectUrlForBackend(key: string, backend: StorageBackend): string {
  switch (backend) {
    case "s3": {
      const s3 = readS3Config();
      if (!s3) throw new Error("S3 storage is not configured");
      if (s3.publicUrl) return `${s3.publicUrl.replace(/\/$/, "")}/${key}`;
      if (s3.endpoint && s3.forcePathStyle) {
        return `${s3.endpoint.replace(/\/$/, "")}/${s3.bucket}/${key}`;
      }
      return `https://${s3.bucket}.s3.${s3.region}.amazonaws.com/${key}`;
    }
    case "blob":
      /*
       * A store KNOWN to be public keeps the direct CDN URL. Anything else —
       * private, or not yet determined — gets our own authorized route.
       *
       * The "not yet determined" half is the fix. The mode is discovered by
       * talking to the store, and the presigned-upload path never does: the
       * browser PUTs the bytes, `/api/uploads/complete` measures them, and the
       * URL is minted in a function that has made no read or write of its own.
       * Guessing "public" there handed a PRIVATE store's objects out as
       * `blob.vercel-storage.com/<key>` — a URL that answers 404 to everybody —
       * so the message sent fine, the thumbnail was a broken image, and opening
       * the file said "couldn't download". Proxying through /api/files works for
       * both store modes and re-checks chat membership per request.
       *
       * Each store is judged on its own pinned mode: the songs store may be
       * public while the original is private (or the reverse), so the lookup
       * is per key, not global.
       */
      return knownBlobAccess(storeForKey(key)) === "public"
        ? `${blobApiBase()}/${key}`
        : `/api/files/${encodeURIComponent(key)}`;
    case "local":
    case "db":
      return `/api/files/${encodeURIComponent(key)}`;
  }
}

/**
 * The URL a client should be given for a stored attachment.
 *
 * The stored `url` column is a record of what was true when the file landed; it
 * is not a promise that the URL still loads. A deployment that later connects a
 * private store, drops `STORAGE_PUBLIC_URL`, or was written by a build that
 * guessed a blob store's access mode has rows full of URLs that answer 404 —
 * and the user's experience of that is "the photo was sent and now it won't
 * open", with no way to repair it short of re-sending the file.
 *
 * So the URL is re-derived on the way out, but only when this deployment would
 * mint a *different kind* of URL: one that points at our own authorized route.
 * A store that is genuinely public keeps handing out its CDN URL, because that
 * is the whole point of connecting one.
 */
export function servingUrlFor(key: string | null, storedUrl: string): string {
  if (!key || !isValidObjectKey(key)) return storedUrl;
  // Already our own route: nothing to heal.
  if (!/^https?:\/\//i.test(storedUrl)) return storedUrl;
  const minted = objectUrl(key);
  return minted.startsWith("/") ? minted : storedUrl;
}

async function deleteObjectFromBackend(backend: StorageBackend, key: string): Promise<void> {
  switch (backend) {
    case "s3": {
      const s3 = readS3Config();
      if (!s3) return;
      const { DeleteObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
      const client = new S3Client(s3ClientArgs(s3));
      await client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: key }));
      return;
    }
    case "blob":
      await deleteBlob(key);
      return;
    case "local": {
      const fs = await import("node:fs/promises");
      await fs.rm(/*turbopackIgnore: true*/ localPathOf(key), { force: true });
      return;
    }
    case "db": {
      try {
        const { db } = await import("./db");
        const { fileObjects } = await import("@/db/schema");
        const { eq } = await import("drizzle-orm");
        await db.delete(fileObjects).where(eq(fileObjects.key, key));
      } catch (err) {
        if (!isMissingFileObjectsTableError(err)) throw err;
      }
      return;
    }
  }
}

/**
 * Every message in an error's `cause` chain, joined.
 *
 * Drizzle wraps the driver's error in a DrizzleQueryError whose own message is
 * only `Failed query: insert into "file_objects" ...` — the actual Postgres
 * text ("relation ... does not exist", SQLSTATE 42P01) lives on `.cause`.
 * Matching just `err.message` therefore never recognised a missing table, so
 * the auto-create retry below never fired and a deployment whose 0005
 * migration had not been applied failed every single upload with the generic
 * "no storage backend" message. Walk the chain instead.
 */
export function errorChainText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 8; depth++) {
    if (cur instanceof Error) {
      parts.push(cur.message);
      // Postgres puts the machine-readable SQLSTATE here; it is far more
      // reliable than matching prose that differs between PG versions.
      const code = (cur as { code?: unknown }).code;
      if (typeof code === "string") parts.push(`code=${code}`);
      cur = cur.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return parts.join(" | ");
}

function isMissingFileObjectsTableError(err: unknown): boolean {
  const msg = errorChainText(err);
  // 42P01 = undefined_table. Checked alongside the prose so the fallback works
  // whether or not the driver surfaces the SQLSTATE.
  return (
    /code=42P01/.test(msg) ||
    /(?:relation|table) .*file_objects.* does not exist/i.test(msg)
  );
}

async function ensureDbStorageTable(): Promise<void> {
  if (!dbStorageReady) {
    dbStorageReady = (async () => {
      const { db } = await import("./db");
      const { sql } = await import("drizzle-orm");
      await db.execute(sql.raw(`
        CREATE TABLE IF NOT EXISTS "file_objects" (
          "key" text PRIMARY KEY NOT NULL,
          "content_type" text NOT NULL,
          "size" integer NOT NULL,
          "data" bytea NOT NULL,
          "created_at" timestamp with time zone DEFAULT now() NOT NULL
        )
      `));
    })();
  }
  try {
    await dbStorageReady;
  } catch (err) {
    dbStorageReady = null;
    throw err;
  }
}

/* ── S3 backend ────────────────────────────────────────────────────────────── */
async function putS3(cfg: S3Config, opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  const { PutObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client(s3ClientArgs(cfg));
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: opts.key,
      Body: opts.body,
      ContentType: opts.contentType,
    })
  );
}

function s3ClientArgs(cfg: S3Config): Record<string, unknown> {
  const args: Record<string, unknown> = {
    region: cfg.region,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    forcePathStyle: cfg.forcePathStyle,
  };
  if (cfg.endpoint) args.endpoint = cfg.endpoint;
  return args;
}

/* ── Vercel Blob backend ───────────────────────────────────────────────────── */

/** The small slice of the SDK this backend uses (also the test seam's shape). */
type BlobSdkClient = {
  put: (pathname: string, body: Buffer, options: PutCommandOptions) => Promise<PutBlobResult>;
  get: (pathname: string, options: GetCommandOptions) => Promise<GetBlobResult | null>;
  del: (urls: string[], options: DeleteCommandOptions) => Promise<void>;
};

let blobSdkOverride: BlobSdkClient | null = null;

/**
 * Test-only: swap the SDK client so the harness can emulate a private store
 * (access-mode mismatch, token-authenticated reads) without network access.
 * Production never calls this.
 */
export function __setBlobSdk(sdk: BlobSdkClient | null): void {
  blobSdkOverride = sdk;
}

async function blobSdk(): Promise<BlobSdkClient> {
  return blobSdkOverride ?? (await import("@vercel/blob"));
}

/**
 * Vercel Blob via the official @vercel/blob SDK.
 *
 * A store is created public or private and every call must state the matching
 * mode — a public-access write to a private store is rejected with a 400
 * ("Cannot use public access on a private store"), which is exactly the
 * production failure this backend is written around. The current mode is
 * resolved once (BLOB_ACCESS, then whatever a previous call pinned); if it
 * turns out to be wrong the store's specific answer is used as the signal to
 * retry once with the other mode instead of failing the upload.
 *
 * Private blobs require a bearer token on read and have no browser-loadable
 * URL, so uploads return the authorized /api/files route, which fetches the
 * bytes here and streams them — chat-participant checks still run per request.
 */
async function putBlob(
  opts: { key: string; body: Uint8Array; contentType: string },
  store: BlobStoreId
): Promise<string> {
  const token = store === "songs" ? readSongsBlobToken() : readBlobToken();
  if (!token) throw new Error(`Vercel Blob store "${store}" is not configured`);

  const preferred = knownBlobAccess(store) ?? "public";
  const attempts: BlobAccess[] = [preferred];
  // An explicit BLOB_ACCESS / SONGS_BLOB_ACCESS is authoritative — never probe around it.
  if (!readBlobAccessEnv(store)) attempts.push(preferred === "public" ? "private" : "public");

  const sdk = await blobSdk();
  let lastErr: unknown;
  for (const access of attempts) {
    try {
      const res = await sdk.put(opts.key, Buffer.from(opts.body), {
        access,
        token,
        // Keep our own UUID key verbatim; the API would otherwise append a suffix.
        addRandomSuffix: false,
        contentType: opts.contentType,
        cacheControlMaxAge: 31536000,
      });
      blobAccessCache[store] = access;
      // Private URLs need a bearer token, so the browser gets our authorized
      // route; public stores keep the CDN URL the SDK returned.
      return access === "private" ? `/api/files/${encodeURIComponent(opts.key)}` : res.url;
    } catch (err) {
      lastErr = err;
      // Wrong mode for this store — retry with the other one.
      if (!isBlobAccessMismatch(err)) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Vercel Blob upload failed");
}

/**
 * Read bytes from a blob store. The SDK derives the store-specific URL (and,
 * for private stores, the required bearer token) from the read-write token.
 *
 * While the mode is unknown both variants are probed in order; the wrong one
 * answers 404/403 from a host that does not exist for this store, and the
 * first success pins the mode for the rest of the process.
 */
async function getBlob(key: string): Promise<StoredObject | null> {
  // A songs key answers from the songs store first. It also keeps walking to
  // the primary store after a miss, because a songs write whose store was
  // down at the time may have landed in the primary chain — a file that
  // "fell back" is still a file the music route must be able to play.
  // Primary keys have exactly one candidate: the original store, as always.
  const candidates: BlobStoreId[] =
    storeForKey(key) === "songs"
      ? readSongsBlobToken()
        ? ["songs", "primary"]
        : ["primary"]
      : ["primary"];

  const sdk = await blobSdk();
  for (const store of candidates) {
    const token = store === "songs" ? readSongsBlobToken() : readBlobToken();
    if (!token) continue;

    const known = knownBlobAccess(store);
    const attempts: BlobAccess[] = known ? [known] : ["public", "private"];
    for (const access of attempts) {
      try {
        const found = await sdk.get(key, {
          access,
          token,
          // Private blobs are cached by the edge between the function and the
          // store; bypassing that cache guarantees the latest bytes.
          useCache: access === "private" ? false : undefined,
        });
        if (found?.statusCode === 200 && found.stream) {
          blobAccessCache[store] = access;
          const body = new Uint8Array(await new Response(found.stream).arrayBuffer());
          return {
            body,
            contentType: found.blob?.contentType || contentTypeForKey(key),
          };
        }
        // 404 from the wrong host while probing — try the other mode.
      } catch {
        // 403/network error from the wrong host while probing — try the other.
      }
    }
  }
  return null;
}

/**
 * Best-effort deletion. The control API wants the real object URL; while the
 * mode is unknown both host forms are attempted. The mode is deliberately NOT
 * pinned here: a delete answer proves nothing about which store is live, and a
 * wrong pin would silently break later reads in a warm process.
 *
 * A songs key is removed from the songs store first, then — because a songs
 * write may have fallen back into the primary chain — from the primary store.
 * Deleting an already-absent object is a no-op, so trying both is harmless; a
 * primary key only ever touches the primary store, as before.
 */
async function deleteBlob(key: string): Promise<void> {
  const candidates: BlobStoreId[] =
    storeForKey(key) === "songs"
      ? readSongsBlobToken()
        ? ["songs", "primary"]
        : ["primary"]
      : ["primary"];

  const sdk = await blobSdk();
  let lastErr: unknown;
  for (const store of candidates) {
    const token = store === "songs" ? readSongsBlobToken() : readBlobToken();
    if (!token) continue;
    const known = knownBlobAccess(store);
    const attempts: BlobAccess[] = known ? [known] : ["public", "private"];
    for (const access of attempts) {
      try {
        await sdk.del([blobStorageUrl(key, access, store)], { token });
        return;
      } catch (err) {
        lastErr = err;
      }
    }
  }
  if (lastErr) logger.warn("Vercel Blob delete failed", { code: "storage_blob_delete_failed", error: lastErr });
}

/* ── Local backend ─────────────────────────────────────────────────────────── */
function localPathOf(key: string): string {
  return `${localRoot()}/${key}`;
}

async function putLocal(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  const fs = await import("node:fs/promises");
  const dir = localPathOf(opts.key.split("/").slice(0, -1).join("/"));
  await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ localPathOf(opts.key), opts.body);
}

/* ── Postgres backend ──────────────────────────────────────────────────────── */
async function putDb(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  try {
    await writeDbObject(opts);
  } catch (err) {
    if (!isMissingFileObjectsTableError(err)) throw err;
    await ensureDbStorageTable();
    await writeDbObject(opts);
  }
}

async function writeDbObject(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  const { db } = await import("./db");
  const { fileObjects } = await import("@/db/schema");
  await db
    .insert(fileObjects)
    .values({
      key: opts.key,
      contentType: opts.contentType,
      size: opts.body.byteLength,
      data: opts.body,
    })
    .onConflictDoUpdate({
      target: fileObjects.key,
      set: { contentType: opts.contentType, size: opts.body.byteLength, data: opts.body },
    });
}

/* ── Content type helpers ──────────────────────────────────────────────────── */

/** Coarse type mapping from the key's extension. */
/**
 * Identify a file from its leading bytes.
 *
 * The multipart `file.type` is whatever the client chose to send, so it decides
 * nothing on its own: an executable can claim to be image/png, and a real SVG
 * can claim to be image/jpeg to dodge the inline-serving rules below. Sniffing
 * the actual magic numbers is what makes the stored contentType trustworthy.
 *
 * Returns null for formats we do not recognise — the caller decides whether an
 * unknown blob is acceptable (it is, for documents) rather than this guessing.
 */
export function sniffContentType(bytes: Uint8Array): string | null {
  const b = bytes;
  const starts = (...sig: number[]) =>
    sig.length <= b.length && sig.every((v, i) => b[i] === v);
  const ascii = (offset: number, text: string) =>
    offset + text.length <= b.length &&
    [...text].every((c, i) => b[offset + i] === c.charCodeAt(0));

  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(4, "ftypavif")) return "image/avif";
  if (ascii(4, "ftypheic") || ascii(4, "ftypheix") || ascii(4, "ftypmif1")) return "image/heic";
  if (starts(0x42, 0x4d)) return "image/bmp";

  if (ascii(4, "ftyp")) {
    // Every ISO-BMFF file shares this header; the brand distinguishes them.
    if (ascii(8, "qt")) return "video/quicktime";
    return "video/mp4";
  }
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) {
    // Matroska/WebM. Audio-only .weba shares the container, so the caller's
    // declared type is allowed to refine this one.
    return "video/webm";
  }
  if (ascii(0, "OggS")) return "audio/ogg";
  if (ascii(0, "ID3") || starts(0xff, 0xfb) || starts(0xff, 0xf3) || starts(0xff, 0xf2)) {
    return "audio/mpeg";
  }
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "audio/wav";
  if (ascii(0, "fLaC")) return "audio/flac";
  if (ascii(0, "%PDF-")) return "application/pdf";
  if (starts(0x50, 0x4b, 0x03, 0x04)) return "application/zip";

  // Anything that looks like markup is treated as markup regardless of what it
  // was labelled, so an SVG cannot smuggle itself in as a JPEG.
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(b.subarray(0, Math.min(b.length, 1024)))
    .trimStart()
    .toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<svg")) {
    return head.includes("<svg") ? "image/svg+xml" : "application/xml";
  }
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) return "text/html";

  return null;
}

/**
 * Content types that must never be served inline from our own origin.
 *
 * An SVG is a document: it can carry <script>, and a browser will happily run
 * it in OUR origin if we hand it back as image/svg+xml, turning "upload a
 * profile picture" into stored XSS against every viewer. HTML is the same
 * problem without the disguise. Neither is worth supporting inline, so both are
 * neutralised to a plain download at serve time — the bytes are still stored
 * and still downloadable, they just cannot execute.
 */
const NEVER_INLINE = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
]);

/**
 * The content type to actually send, and whether it may render inline.
 *
 * Used by the file route so the decision lives next to the table that produced
 * the type in the first place.
 */
export function safeServingType(contentType: string): {
  contentType: string;
  inline: boolean;
} {
  const base = contentType.split(";")[0].trim().toLowerCase();
  if (NEVER_INLINE.has(base)) {
    return { contentType: "application/octet-stream", inline: false };
  }
  // Only types a browser is meant to render get to render. Anything else —
  // including the opaque application/octet-stream a neutralised or
  // unrecognised file ends up as — is a download, so nothing can be coaxed
  // into displaying in our origin by dressing up its file extension.
  const inline =
    base.startsWith("image/") ||
    base.startsWith("video/") ||
    base.startsWith("audio/") ||
    base === "application/pdf" ||
    base === "text/plain";
  return { contentType, inline };
}

export function contentTypeForKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
    webp: "image/webp", avif: "image/avif", heic: "image/heic", svg: "image/svg+xml",
    mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4",
    mp3: "audio/mpeg", m4a: "audio/mp4", weba: "audio/webm", ogg: "audio/ogg",
    wav: "audio/wav", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg",
    pdf: "application/pdf", json: "application/json", txt: "text/plain",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * Uploads happen in the /api/uploads route so the caller gets metadata back
 * before the message row (and its attachment rows) is ever created.
 */
