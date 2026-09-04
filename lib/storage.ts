/**
 * Object-storage abstraction for message attachments.
 *
 * The rule that keeps the database from filling up: **file bytes never touch
 * Postgres.** Each attachment is a tiny metadata row; its content lives in
 * object storage. This module picks the backend from the environment:
 *
 *   • S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, …) when the
 *     STORAGE_* variables are set. R2/MinIO only need a custom endpoint.
 *   • A local filesystem folder otherwise (demo / local dev), so the feature is
 *     fully usable before any cloud account is configured. Local files are
 *     served back through GET /api/files/… (authenticated).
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

/** Persist an object. Returns the storage key. */
export async function putObject(opts: {
  key: string;
  body: Uint8Array;
  contentType: string;
}): Promise<void> {
  const s3 = readS3Config();
  if (s3) return putS3(s3, opts);
  return putLocal(opts);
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
  // Local backend is streamed back through an authenticated route.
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
  const fs = await import("node:fs/promises");
  await fs.rm(localPathOf(key), { force: true }).catch(() => {});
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

/* ── Local backend ───────────────────────────────────────────────────────── */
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

/** Absolute path to a local object, or null when the key is unsafe/missing. */
export async function localObject(key: string): Promise<{ path: string } | null> {
  if (!isValidObjectKey(key)) return null;
  const fs = await import("node:fs/promises");
  const abs = localPathOf(key);
  const root = localRoot();
  // Guard against any attempt to escape the upload root via a crafted key.
  if (!abs.startsWith(root + "/") && abs !== root) return null;
  try {
    const st = await fs.stat(abs);
    if (!st.isFile()) return null;
    return { path: abs };
  } catch {
    return null;
  }
}

/**
 * Uploads happen in the /api/uploads route so the caller gets metadata back
 * before the message row (and its attachment rows) is ever created.
 */
