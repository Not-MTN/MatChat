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

/** The backend in use for this process (resolved on first call, then cached). */
let backendCache: Promise<StorageBackend> | null = null;
let localUsableProbe: Promise<boolean> | null = null;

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

/**
 * Test-only: forget the cached backend/writability probes so a suite can drive
 * the selection logic with different environment variables in one process.
 * Production never calls this — the environment is fixed at boot.
 */
export function __resetStorageCache(): void {
  backendCache = null;
  localUsableProbe = null;
}

export function activeBackend(): Promise<StorageBackend> {
  if (!backendCache) {
    backendCache = (async () => {
      const forced = (process.env.STORAGE_BACKEND || "").trim().toLowerCase();
      if (forced === "s3" || forced === "blob" || forced === "local" || forced === "db") {
        return forced;
      }
      if (readS3Config()) return "s3";
      if (readBlobToken()) return "blob";
      if (await probeLocalUsable()) return "local";
      return "db";
    })();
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
export async function putObject(opts: {
  key: string;
  body: Uint8Array;
  contentType: string;
}): Promise<PutResult> {
  if (!isValidObjectKey(opts.key)) throw new Error("Invalid object key");
  const backend = await activeBackend();
  switch (backend) {
    case "s3": {
      const s3 = readS3Config();
      if (!s3) throw new Error("S3 storage is not configured");
      await putS3(s3, opts);
      return { backend, url: objectUrl(opts.key) };
    }
    case "blob": {
      const token = readBlobToken();
      if (!token) throw new Error("Vercel Blob is not configured");
      const url = await putBlob(token, opts);
      return { backend, url };
    }
    case "local": {
      await putLocal(opts);
      return { backend, url: objectUrl(opts.key) };
    }
    case "db": {
      if (opts.body.byteLength > DB_OBJECT_LIMIT) throw new ObjectTooLargeError(DB_OBJECT_LIMIT);
      await putDb(opts);
      return { backend, url: objectUrl(opts.key) };
    }
  }
}

/** A stored object's bytes, or null when it cannot be found. */
export type StoredObject = { body: Uint8Array; contentType: string };

export async function getObject(key: string): Promise<StoredObject | null> {
  if (!isValidObjectKey(key)) return null;
  const backend = await activeBackend();
  try {
    switch (backend) {
      case "local": {
        const fs = await import("node:fs/promises");
        const abs = localPathOf(key);
        if (!abs.startsWith(localRoot() + "/")) return null;
        const data = await fs.readFile(abs);
        return { body: new Uint8Array(data), contentType: contentTypeForKey(key) };
      }
      case "db": {
        const { db } = await import("./db");
        const { fileObjects } = await import("@/db/schema");
        const { eq } = await import("drizzle-orm");
        const rows = await db.select().from(fileObjects).where(eq(fileObjects.key, key)).limit(1);
        const row = rows[0];
        if (!row) return null;
        return { body: row.data, contentType: row.contentType };
      }
      case "s3":
      case "blob": {
        // Remote stores are normally loaded straight from their own URL; this
        // keeps older rows (whose stored URL is /api/files/…) working.
        const res = await fetch(objectUrl(key), { cache: "no-store" });
        if (!res.ok) return null;
        return { body: new Uint8Array(await res.arrayBuffer()), contentType: contentTypeForKey(key) };
      }
    }
  } catch (err) {
    console.error(`[storage] failed to read ${key}:`, err);
    return null;
  }
}

/**
 * Resolve a browser-loadable URL for a stored key. Remote backends get an
 * absolute URL; local and database objects are streamed back through the
 * authenticated /api/files route.
 */
export function objectUrl(key: string): string {
  const s3 = readS3Config();
  if (s3) {
    if (s3.publicUrl) return `${s3.publicUrl.replace(/\/$/, "")}/${key}`;
    if (s3.endpoint && s3.forcePathStyle) {
      return `${s3.endpoint.replace(/\/$/, "")}/${s3.bucket}/${key}`;
    }
    return `https://${s3.bucket}.s3.${s3.region}.amazonaws.com/${key}`;
  }
  if (readBlobToken()) return `${blobApiBase()}/${key}`;
  return `/api/files/${encodeURIComponent(key)}`;
}

/** Best-effort deletion (used when a message is deleted, or an upload is orphaned). */
export async function deleteObject(key: string): Promise<void> {
  if (!isValidObjectKey(key)) return;
  const backend = await activeBackend();
  try {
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
          body: JSON.stringify({ urls: [objectUrl(key)] }),
        });
        return;
      }
      case "local": {
        const fs = await import("node:fs/promises");
        await fs.rm(localPathOf(key), { force: true });
        return;
      }
      case "db": {
        const { db } = await import("./db");
        const { fileObjects } = await import("@/db/schema");
        const { eq } = await import("drizzle-orm");
        await db.delete(fileObjects).where(eq(fileObjects.key, key));
        return;
      }
    }
  } catch {
    /* orphaned objects are harmless; ignore */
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
  return json?.url || objectUrl(opts.key);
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
