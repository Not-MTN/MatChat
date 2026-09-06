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
 *      Vercel dashboard, no code changes.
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
 */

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

function blobApiBase(): string {
  return (process.env.BLOB_API_URL || "https://blob.vercel-storage.com").replace(/\/$/, "");
}

/** Local backend root directory. */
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
export function newObjectKey(mime: string, kind?: string, uploaderId?: string): string {
  const folder = kind && /^[a-z_]+$/.test(kind) ? kind : "document";
  const id = crypto.randomUUID();
  const owner = uploaderId && /^[0-9a-f-]{36}$/i.test(uploaderId) ? `${uploaderId.toLowerCase()}/` : "";
  return `attachments/${folder}/${owner}${id}.${extFor(mime)}`;
}

/**
 * The uploader encoded in a key by newObjectKey, or null for keys written
 * before that was introduced (those are authorized purely by attachment
 * ownership; see the /api/files route).
 */
export function objectKeyUploader(key: string): string | null {
  const m = /^attachments\/[a-z_]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//.exec(key);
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
          await fs.mkdir(root, { recursive: true });
          const marker = `${root}/.write-probe-${crypto.randomUUID()}`;
          await fs.writeFile(marker, "ok");
          await fs.rm(marker, { force: true });
          return true;
        } catch (err) {
          console.warn(
            "[storage] local upload directory is not writable — falling back:",
            (err as Error)?.message
          );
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
 */
function readBackends(): StorageBackend[] {
  const forced = readForcedBackend();
  if (forced) return [forced];

  const backends: StorageBackend[] = ["local", "db"];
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
export async function putObject(opts: ObjectWrite): Promise<PutResult> {
  if (!isValidObjectKey(opts.key)) throw new Error("Invalid object key");

  const forced = readForcedBackend();
  const failures: string[] = [];
  for (const backend of await writeBackends()) {
    try {
      return await putObjectToBackend(backend, opts);
    } catch (err) {
      if (err instanceof ObjectTooLargeError) throw err;
      if (forced) throw err;
      // The chain, not just the top message: a wrapped driver error would
      // otherwise report a useless "Failed query: insert into ..." and hide
      // the reason the backend actually rejected the write.
      failures.push(`${backend}: ${errorChainText(err)}`);
      console.warn(`[storage] ${backend} write failed — trying the next backend:`, err);
    }
  }

  throw new Error(failures.length ? failures.join(" | ") : "No storage backend is available");
}

/** A stored object's bytes, or null when it cannot be found. */
export type StoredObject = { body: Uint8Array; contentType: string };

export async function getObject(key: string): Promise<StoredObject | null> {
  if (!isValidObjectKey(key)) return null;

  const forced = readForcedBackend();
  for (const backend of readBackends()) {
    try {
      const found = await getObjectFromBackend(backend, key);
      if (found) return found;
    } catch (err) {
      if (forced) {
        console.error(`[storage] failed to read ${key}:`, err);
        return null;
      }
      console.warn(`[storage] ${backend} read failed — trying the next backend:`, err);
    }
  }
  return null;
}

/**
 * Resolve a browser-loadable URL for a stored key. Remote backends get an
 * absolute URL; local and database objects are streamed back through the
 * authenticated /api/files route.
 */
export function objectUrl(key: string): string {
  const forced = readForcedBackend();
  if (forced) return objectUrlForBackend(key, forced);
  if (readS3Config()) return objectUrlForBackend(key, "s3");
  if (readBlobToken()) return objectUrlForBackend(key, "blob");
  return objectUrlForBackend(key, "db");
}

/** Best-effort deletion (used when a message is deleted, or an upload is orphaned). */
export async function deleteObject(key: string): Promise<void> {
  if (!isValidObjectKey(key)) return;

  const forced = readForcedBackend();
  for (const backend of readBackends()) {
    try {
      await deleteObjectFromBackend(backend, key);
    } catch (err) {
      if (forced) break;
      console.warn(`[storage] ${backend} delete failed — trying the next backend:`, err);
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
      const token = readBlobToken();
      if (!token) throw new Error("Vercel Blob is not configured");
      const url = await putBlob(token, opts);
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
        const data = await fs.readFile(abs);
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
    case "s3":
    case "blob": {
      const res = await fetch(objectUrlForBackend(key, keyBackend), { cache: "no-store" });
      if (!res.ok) return null;
      return { body: new Uint8Array(await res.arrayBuffer()), contentType: contentTypeForKey(key) };
    }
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
      return `${blobApiBase()}/${key}`;
    case "local":
    case "db":
      return `/api/files/${encodeURIComponent(key)}`;
  }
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
    case "blob": {
      const token = readBlobToken();
      if (!token) return;
      await fetch(`${blobApiBase()}/delete`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "x-api-version": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ urls: [objectUrlForBackend(key, backend)] }),
      });
      return;
    }
    case "local": {
      const fs = await import("node:fs/promises");
      await fs.rm(localPathOf(key), { force: true });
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

/**
 * Vercel Blob over its REST API (no SDK dependency). Objects are written
 * publicly readable — they are per-message attachments addressed by an
 * unguessable UUID key, the same model as a public S3 bucket.
 */
async function putBlob(token: string, opts: { key: string; body: Uint8Array; contentType: string }): Promise<string> {
  const res = await fetch(`${blobApiBase()}/${opts.key}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "x-api-version": "1",
      "x-content-type": opts.contentType,
      "content-type": opts.contentType,
      access: "public",
      // Keep our own key verbatim; the API would otherwise append a suffix.
      "x-add-random-suffix": "0",
      "cache-control": "public, max-age=31536000, immutable",
    },
    // Buffer (a Uint8Array over an ArrayBuffer) rather than the possibly
    // shared-buffer view, which the fetch typings reject as a body.
    body: Buffer.from(opts.body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Vercel Blob upload failed (${res.status}) ${detail.slice(0, 300)}`);
  }
  const json = (await res.json().catch(() => null)) as { url?: string } | null;
  return json?.url || objectUrlForBackend(opts.key, "blob");
}

/* ── Local backend ─────────────────────────────────────────────────────────── */
function localPathOf(key: string): string {
  return `${localRoot()}/${key}`;
}

async function putLocal(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  const fs = await import("node:fs/promises");
  const dir = localPathOf(opts.key.split("/").slice(0, -1).join("/"));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(localPathOf(opts.key), opts.body);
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
