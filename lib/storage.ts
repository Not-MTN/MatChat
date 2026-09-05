/**
 * Object-storage abstraction for message attachments.
 *
 * The rule that keeps the database from filling up: **file bytes prefer to live
 * outside Postgres.** Each attachment is a tiny metadata row; its content lives
 * in object storage. This module picks the backend from the environment, with a
 * cascade that keeps uploads working in every deployment shape:
 *
 *   1. S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, …) when the
 *      STORAGE_* variables are set. R2/MinIO only need a custom endpoint.
 *   2. A local filesystem folder when the disk is writable (dev / self-hosted).
 *      Local files are served back through GET /api/files/… (authenticated).
 *   3. A small Postgres `file_blobs` table (bytea, size-capped) as the
 *      zero-config fallback. Serverless hosts (Vercel) mount a read-only
 *      filesystem, so without this tier every upload used to 500 until a bucket
 *      was configured. Also served through GET /api/files/….
 *
 * Configure production on Vercel with:
 *
 *   STORAGE_ACCESS_KEY_ID      = <your access key id>
 *   STORAGE_SECRET_ACCESS_KEY  = <your secret access key>
 *   STORAGE_BUCKET             = matchat-attachments
 *   STORAGE_ENDPOINT           = (R2/MinIO only) https://<account>.r2.cloudflarestorage.com
 *   STORAGE_REGION             = auto (default us-east-1)
 *   STORAGE_PUBLIC_URL         = optional public base URL for the bucket
 *   STORAGE_FORCE_PATH_STYLE   = true for MinIO
 */

import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { fileBlobs } from "@/db/schema";

type S3Config = {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  publicUrl?: string;
};

/** S3-compatible storage configuration from STORAGE_* env vars, or null. */
export function readS3Config(): S3Config | null {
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

/** Local backend root directory. */
function localRoot(): string {
  return (
    process.env.STORAGE_UPLOAD_DIR ||
    (process.cwd() + "/.data/uploads")
  );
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
 */
export function newObjectKey(mime: string, kind?: string): string {
  const folder = kind && /^[a-z_]+$/.test(kind) ? kind : "document";
  const id = crypto.randomUUID();
  return `attachments/${folder}/${id}.${extFor(mime)}`;
}

/** Whether a key looks like one of ours (no traversal / path surprises). */
export function isValidObjectKey(key: string): boolean {
  return typeof key === "string" && /^[a-z0-9/._-]+$/.test(key) && !key.includes("..");
}

/**
 * Which of the non-S3 backends a locally-served object should use. The probe
 * result is cached for the process lifetime: one write test tells us whether
 * the filesystem is writable at all (it is not on Vercel — every upload then
 * transparently lands in Postgres instead of failing with EROFS).
 */
let fsWritablePromise: Promise<boolean> | null = null;

/**
 * Whether the local uploads folder can be written to (probed once per process).
 * Exported so the uploads route can tighten size limits when the Postgres
 * fallback backend is about to be used.
 */
export function fsWritable(): Promise<boolean> {
  fsWritablePromise ??= (async () => {
    // The probe must never wedge an upload: on exotic filesystems (procfs,
    // a stalled FUSE mount, …) a filesystem call can hang indefinitely. Race
    // it with a short timer and treat "too slow" as "not writable" — the
    // Postgres fallback is always a safe answer.
    const PROBE_TIMEOUT_MS = 1500;
    try {
      const probe = (async () => {
        const fs = await import("node:fs/promises");
        const path = await import("node:path");
        const root = localRoot();
        await fs.mkdir(root, { recursive: true });
        const probeFile = path.join(root, `.probe-${crypto.randomUUID()}`);
        await fs.writeFile(probeFile, "ok");
        await fs.rm(probeFile, { force: true });
        return true;
      })();
      const timeout = new Promise<false>((resolve) => setTimeout(() => resolve(false), PROBE_TIMEOUT_MS));
      const writable = await Promise.race([probe, timeout]);
      if (!writable) {
        console.warn("[storage] local uploads folder not writable (or too slow) — using the Postgres file_blobs backend.");
      }
      return writable;
    } catch (err) {
      console.warn(
        "[storage] local uploads folder is not writable — falling back to the Postgres file_blobs backend.",
        err instanceof Error ? err.message : err
      );
      return false;
    }
  })();
  return fsWritablePromise;
}

/** Persist an object (S3 → local FS → Postgres). Returns the storage key. */
export async function putObject(opts: {
  key: string;
  body: Uint8Array;
  contentType: string;
}): Promise<void> {
  const s3 = readS3Config();
  if (s3) return putS3(s3, opts);

  if (await fsWritable()) {
    try {
      return await putLocal(opts);
    } catch (err) {
      // Writable at probe time but not now (disk filled, RO flip-flop, …) —
      // don't lose the upload, store it in Postgres instead.
      console.error("[storage] local write failed, falling back to Postgres:", err);
    }
  }
  return putDb(opts);
}

/** Resolve a browser-loadable URL for a stored key. */
export function objectUrl(key: string): string {
  const s3 = readS3Config();
  if (s3) {
    if (s3.publicUrl) return `${s3.publicUrl.replace(/\/$/, "")}/${key}`;
    if (s3.endpoint && s3.forcePathStyle) {
      return `${s3.endpoint.replace(/\/$/, "")}/${s3.bucket}/${key}`;
    }
    return `https://${s3.bucket}.s3.${s3.region}.amazonaws.com/${key}`;
  }
  // Local + Postgres backends are streamed back through an authenticated route.
  return `/api/files/${encodeURIComponent(key)}`;
}

/** Best-effort deletion (used when a send is cancelled after upload). */
export async function deleteObject(key: string): Promise<void> {
  if (!isValidObjectKey(key)) return;
  const s3 = readS3Config();
  if (s3) {
    try {
      const { DeleteObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
      const client = new S3Client(s3ClientArgs(s3));
      await client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: key }));
    } catch {
      /* orphaned objects are harmless; ignore */
    }
    return;
  }
  if (await fsWritable()) {
    const fs = await import("node:fs/promises");
    await fs.rm(localPathOf(key), { force: true }).catch(() => {});
  }
  await db.delete(fileBlobs).where(eq(fileBlobs.key, key)).catch(() => {});
}

/** A stored object readable by the /api/files route (local FS or Postgres). */
export type StoredObject = {
  body: Buffer;
  contentType: string;
};

/**
 * Fetch bytes for a locally-served key. Checks the filesystem first (objects
 * from before a Postgres fallback migration keep working), then the database.
 */
export async function getStoredObject(key: string): Promise<StoredObject | null> {
  if (!isValidObjectKey(key)) return null;

  if (await fsWritable()) {
    const fs = await import("node:fs/promises");
    try {
      const abs = localPathOf(key);
      const root = localRoot();
      if (abs.startsWith(root + "/") || abs === root) {
        const data = await fs.readFile(abs);
        return { body: data, contentType: contentTypeForKey(key) };
      }
    } catch {
      /* not on disk — try the database */
    }
  }

  try {
    const rows = await db
      .select({ data: fileBlobs.data, contentType: fileBlobs.contentType })
      .from(fileBlobs)
      .where(eq(fileBlobs.key, key))
      .limit(1);
    if (rows.length > 0) {
      return { body: Buffer.from(rows[0].data), contentType: rows[0].contentType };
    }
  } catch (err) {
    console.error("[storage] file_blobs read failed:", err);
  }
  return null;
}

/* ── S3 backend ──────────────────────────────────────────────────────────── */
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

/* ── Local filesystem backend ────────────────────────────────────────────── */
function localPathOf(key: string): string {
  const root = localRoot();
  return `${root}/${key}`;
}

async function putLocal(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  if (!isValidObjectKey(opts.key)) throw new Error("Invalid object key");
  const fs = await import("node:fs/promises");
  const dir = localPathOf(opts.key.split("/").slice(0, -1).join("/"));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(localPathOf(opts.key), opts.body);
}

/* ── Postgres fallback backend (bytea, size-capped) ──────────────────────── */
async function putDb(opts: { key: string; body: Uint8Array; contentType: string }): Promise<void> {
  if (!isValidObjectKey(opts.key)) throw new Error("Invalid object key");
  await db.insert(fileBlobs).values({
    key: opts.key,
    data: Buffer.from(opts.body),
    contentType: opts.contentType,
    size: opts.body.byteLength,
  });
}

/** Coarse type mapping from the key's extension (FS backend + display). */
function contentTypeForKey(key: string): string {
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
