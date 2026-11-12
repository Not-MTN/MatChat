import { logger } from "./log";
import { blobAuthFor, blobCallAuth, sniffContentType } from "./storage";
import { anyBlobStoreConfigured, storeAccessEnv, storeId, storeRefForKey } from "./blob-stores";

/**
 * Direct-to-storage uploads: hand the browser a URL to PUT the bytes to.
 *
 * ── WHY THIS EXISTS AT ALL ──────────────────────────────────────────────────
 * A proxied upload (client → our function → the bucket) is not a stylistic
 * choice, it is a hard limit: Vercel caps a request body at ~4.5 MB, so a 200 MB
 * video cannot travel that route no matter what this repository sets
 * `experimental.proxyClientMaxBodySize` to. The only architecture that supports
 * the file sizes the product promises on the platform it deploys to is one where
 * our server authorises the write and the storage service receives the bytes.
 *
 * ── WHAT "AUTHORISE" MEANS HERE ─────────────────────────────────────────────
 * A presigned URL is a bearer credential, so it is minted only for a key this
 * process chose (never one the caller named), with an expiry of minutes, scoped
 * to a single object, and with the provider told the maximum size and the allowed
 * content types — Vercel Blob enforces both at its edge, which is the difference
 * between "we asked the client nicely" and a limit. (The ceiling this app applies
 * on top is in lib/uploads.ts; the S3 presign cannot express one, so that one
 * carries the weight there, together with the post-upload verification.)
 *
 * A key is never reused or overwritten: `allowOverwrite` is left at its default
 * and every key embeds a fresh random component, so a leaked presign URL cannot
 * replace somebody else's photo with yours.
 *
 * ── THE FALLBACK ────────────────────────────────────────────────────────────
 * When neither provider is configured (local disk, or the Postgres store) this
 * module declines — `presignUploadUrl` returns null — and the caller uses the
 * proxied endpoint, which still enforces every other rule. Direct upload is an
 * *optimisation for large files on the platform that needs it*, not a second
 * security model to keep in sync.
 */

/** Which store a direct upload would land in. */
export type DirectBackend = "s3" | "blob";

export type PresignedUpload = {
  backend: DirectBackend;
  /** The URL to PUT the bytes to. Absolute, because the browser cannot POST a body to a relative one on another origin. */
  url: string;
  method: "PUT";
  /**
   * Headers to send. What they *guarantee* differs by backend, and the
   * difference matters:
   *
   *  • Vercel Blob enforces `allowedContentTypes` at its edge — a PUT whose type
   *    is not on the list is refused there, whatever the client tried.
   *  • An S3 presigned URL signs `host` only (verified against the SDK, not
   *    assumed), so `Content-Type` here is a request to the client, not a
   *    constraint on it: a client can store a different label on the object.
   *    That is why `retypeStoredObject` rewrites the object's own metadata from
   *    the type we measured, and why nothing in the read path trusts the label:
   *    /api/files derives the served type from the sniffed bytes and
   *    `safeServingType`, and completion refuses a file whose bytes contradict
   *    its kind.
   */
  headers: Record<string, string>;
  /** Seconds until the URL stops working. Kept short: it is a upload window, not a link to share. */
  expiresInSeconds: number;
  /** Absolute expiry, ms since epoch, for the client's own countdown. */
  expiresAt: number;
};

/** How long a presigned URL stays usable. Uploads of 200 MB on a phone network need room. */
export const PRESIGN_TTL_SECONDS = 15 * 60;

/** Result of looking at what actually landed in the bucket. */
export type ObjectStat = {
  size: number;
  contentType: string | null;
  /** Entity tag where the backend provides one (S3); used to reject a swapped object. */
  etag: string | null;
};

function readS3(): {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
} | null {
  const bucket = process.env.STORAGE_BUCKET?.trim();
  const accessKeyId = process.env.STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.STORAGE_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    region: process.env.STORAGE_REGION?.trim() || "us-east-1",
    endpoint: process.env.STORAGE_ENDPOINT?.trim() || undefined,
    forcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE === "true",
  };
}

/**
 * True when a direct (browser → bucket) upload is possible with the current env.
 *
 * `key` narrows the answer to the store that key belongs to: a songs key can
 * only be presigned when the SONGS store is configured (a primary credential
 * cannot sign a PUT into the other store), and a primary key only when the
 * original store is. Omit it for environment-level questions ("can direct
 * upload happen here at all?"), where any configured store counts.
 */
export function directUploadAvailable(key?: string): DirectBackend | null {
  const forced = (process.env.STORAGE_BACKEND || "").trim().toLowerCase();
  if (forced === "local" || forced === "db" || forced === "postgres") return null;
  if (forced === "s3") return readS3() ? "s3" : null;
  if (forced === "blob") return (key !== undefined ? blobAuthFor(key) : anyBlobStoreConfigured()) ? "blob" : null;
  // Same precedence as lib/storage.ts: S3 first, then Blob.
  if (readS3()) return "s3";
  if (key !== undefined) return blobAuthFor(key) ? "blob" : null;
  return anyBlobStoreConfigured() ? "blob" : null;
}

/**
 * Mint a presigned PUT for one object key.
 *
 * Returns null when no direct-capable backend is configured — the caller falls
 * back to the proxied endpoint rather than failing the user's upload.
 */
export async function presignUploadUrl(params: {
  key: string;
  contentType: string;
  maxSizeBytes: number;
  allowedContentTypes?: string[];
  ttlSeconds?: number;
}): Promise<PresignedUpload | null> {
  const ttl = params.ttlSeconds ?? PRESIGN_TTL_SECONDS;
  // Key-scoped: a songs key presigns against the songs store's token, a
  // primary key against the original one.
  const backend = directUploadAvailable(params.key);
  if (!backend) return null;

  try {
    if (backend === "s3") return await presignS3(params, ttl);
    return await presignBlob(params, ttl);
  } catch (err) {
    // A provider that will not sign is a reason to use the fallback, not a
    // reason to lose the file: the proxied path works for everything except the
    // largest files, and a 4 MB photo should still upload.
    logger.warn("presign failed, caller will fall back to proxied upload", {
      code: "presign_failed",
      backend,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function presignS3(
  params: { key: string; contentType: string; allowedContentTypes?: string[] },
  ttl: number
): Promise<PresignedUpload> {
  const cfg = readS3();
  if (!cfg) throw new Error("S3 storage is not configured");
  const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const client = new S3Client({
    region: cfg.region,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    forcePathStyle: cfg.forcePathStyle,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
  });
  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: params.key,
    // Advisory label only — SigV4 for a presigned PUT signs `host`, so this is
    // not enforced at the bucket. See PresignedUpload.headers.
    ContentType: params.contentType,
    Metadata: { "matchat-pending-verification": "true" },
  });
  const url = await getSignedUrl(client, command, { expiresIn: ttl });
  return {
    backend: "s3",
    url,
    method: "PUT",
    headers: { "Content-Type": params.contentType },
    expiresInSeconds: ttl,
    expiresAt: Date.now() + ttl * 1000,
  };
}

async function presignBlob(
  params: { key: string; contentType: string; maxSizeBytes: number; allowedContentTypes?: string[] },
  ttl: number
): Promise<PresignedUpload> {
  const store = storeRefForKey(params.key);
  // A read-write token, or the store id the SDK pairs with the runtime's OIDC
  // token — Vercel Signed URLs are issued with either credential.
  const configured = blobAuthFor(params.key);
  if (!configured) throw new Error(`Vercel Blob store "${storeId(store)}" is not configured`);
  const auth = blobCallAuth(configured);
  const blob = await import("@vercel/blob");
  // The store the key belongs to decides the access mode — every store was
  // created independently, so BLOB_ACCESS never applies to any other one.
  // Never default an unknown store to public: Vercel's new stores can be
  // private, and a public presign cannot upload to them. Operators using a
  // public store must set its access mode explicitly.
  const access = storeAccessEnv(store) === "public" ? "public" : "private";
  const allowed = params.allowedContentTypes?.length
    ? params.allowedContentTypes
    : [params.contentType];

  const issued = await blob.issueSignedToken({
    ...auth,
    pathname: params.key,
    operations: ["put"],
    // Both limits are handed to the store itself, so an oversized or
    // mis-typed PUT is rejected by the service rather than discovered by us
    // afterwards.
    maximumSizeInBytes: Math.max(1, Math.floor(params.maxSizeBytes)),
    allowedContentTypes: allowed,
    validUntil: Date.now() + ttl * 1000,
  });
  const { presignedUrl } = await blob.presignUrl(
    { clientSigningToken: issued.clientSigningToken, delegationToken: issued.delegationToken },
    {
      operation: "put",
      pathname: params.key,
      access,
      allowedContentTypes: allowed,
      maximumSizeInBytes: Math.max(1, Math.floor(params.maxSizeBytes)),
      addRandomSuffix: false,
      cacheControlMaxAge: 31536000,
    }
  );
  return {
    backend: "blob",
    url: presignedUrl,
    method: "PUT",
    headers: { "Content-Type": params.contentType },
    expiresInSeconds: ttl,
    expiresAt: Date.now() + ttl * 1000,
  };
}

/**
 * Ask the store what actually arrived.
 *
 * The whole point: the client's `size` and `type` fields are claims, and a claim
 * is not a control. This is the measurement the attachment row is written from,
 * and the reason an "image" that turns out to be a 400 MB file or an HTML
 * document never becomes a message.
 *
 * Null means the object is not there (the upload was abandoned, or the presign
 * expired before the PUT) — the caller treats that as "not completed", never as
 * permission to attach nothing.
 */
export async function statStoredObject(backend: DirectBackend, key: string): Promise<ObjectStat | null> {
  if (backend === "s3") {
    const cfg = readS3();
    if (!cfg) return null;
    const { HeadObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    });
    try {
      const head = await client.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
      return {
        size: Number(head.ContentLength ?? 0),
        contentType: head.ContentType ?? null,
        etag: head.ETag ?? null,
      };
    } catch (err) {
      const name = (err as { name?: string })?.name ?? "";
      const code = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      // 404/403 both mean "we cannot attest to these bytes", which is the same
      // answer for the caller: refuse the attachment.
      if (/NotFound|NoSuchKey/.test(name) || code === 404 || code === 403) return null;
      throw err;
    }
  }

  const configured = blobAuthFor(key);
  if (!configured) return null;
  const blob = await import("@vercel/blob");
  try {
    const found = await blob.head(key, { ...blobCallAuth(configured) });
    return { size: Number(found.size ?? 0), contentType: found.contentType ?? null, etag: null };
  } catch (err) {
    if (err instanceof blob.BlobNotFoundError || /not.*found/i.test(String((err as Error)?.message))) return null;
    throw err;
  }
}

/**
 * Make the object's own metadata say what we measured.
 *
 * Only S3 needs this, and only because its presigned PUT does not sign
 * `Content-Type`: without a rewrite, an object we accepted as `image/png` can
 * carry `text/html` in its own metadata — which is harmless through /api/files
 * (the served type is derived there) but a live XSS payload through a public CDN
 * URL on a bucket with `STORAGE_PUBLIC_URL` set. Rather than argue that the CDN
 * path is not our problem, the label is corrected where it can be corrected:
 * a same-key CopyObject with `MetadataDirective: REPLACE` is a metadata-only
 * rewrite, done inside the region, and no bytes pass through this function.
 *
 * Failures are returned, not thrown: a stored object whose label we could not
 * fix is still a valid upload, and losing the user's file over a metadata
 * rewrite would be the worse bug. The caller logs it.
 */
export async function retypeStoredObject(
  backend: DirectBackend,
  key: string,
  verifiedContentType: string
): Promise<{ ok: boolean; reason?: string }> {
  if (backend !== "s3") return { ok: true };
  const cfg = readS3();
  if (!cfg) return { ok: false, reason: "s3-unconfigured" };
  try {
    const { CopyObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    });
    await client.send(
      new CopyObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
        CopySource: `${cfg.bucket}/${key}`,
        MetadataDirective: "REPLACE",
        ContentType: verifiedContentType,
        // The rewrite replaces ALL metadata, so the marker is re-stamped rather
        // than silently dropped — it is what tells an operator that an object
        // passed verification.
        Metadata: { "matchat-validated": "true" },
      })
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.slice(0, 200) : "unknown" };
  }
}

/**
 * Read the first bytes of a stored object to identify what it really is.
 *
 * Magic numbers live at the start of every format we accept, so a bounded prefix
 * read decides "is this the image/video it claims to be" without pulling 200 MB
 * through the function. The range request is what makes that cheap; a backend
 * that ignores Range would return the whole object, so the response is truncated
 * defensively either way.
 */
export async function sniffStoredObject(
  backend: DirectBackend,
  key: string,
  bytes = 65536
): Promise<string | null> {
  const prefix = await readObjectPrefix(backend, key, bytes);
  return prefix ? sniffContentType(prefix) : null;
}

async function readObjectPrefix(backend: DirectBackend, key: string, bytes: number): Promise<Uint8Array | null> {
  try {
    if (backend === "blob") {
      // The SDK's `get` has no range support, and pulling a 200 MB object
      // through the function to read its first 64 KB would recreate the very
      // problem this module exists to solve. A presigned GET does support Range,
      // so the prefix is fetched directly from the store's edge.
      const configured = blobAuthFor(key);
      if (!configured) return null;
      const auth = blobCallAuth(configured);
      const blob = await import("@vercel/blob");
      const access = storeAccessEnv(storeRefForKey(key)) === "public" ? "public" : "private";
      const issued = await blob.issueSignedToken({
        ...auth,
        pathname: key,
        operations: ["get"],
        validUntil: Date.now() + 60_000,
      });
      const { presignedUrl } = await blob.presignUrl(
        { clientSigningToken: issued.clientSigningToken, delegationToken: issued.delegationToken },
        { operation: "get", pathname: key, access, useCache: false }
      );
      const res = await fetch(presignedUrl, {
        headers: { Range: `bytes=0-${bytes - 1}` },
        cache: "no-store",
      });
      if (!res.ok && res.status !== 206) return null;
      const body = new Uint8Array(await res.arrayBuffer());
      // Truncated defensively: a store that ignored the Range header would
      // otherwise hand the whole object to a function that asked for 64 KB.
      return body.subarray(0, bytes);
    }
    const cfg = readS3();
    if (!cfg) return null;
    const { GetObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    });
    const res = await client.send(
      new GetObjectCommand({ Bucket: cfg.bucket, Key: key, Range: `bytes=0-${bytes - 1}` })
    );
    if (!res.Body) return null;
    const chunk = await res.Body.transformToByteArray();
    return chunk.slice(0, bytes);
  } catch (err) {
    // A sniff that could not run is not a sniff that passed: the caller must
    // treat null as "cannot verify", never as "no objection".
    logger.warn("object prefix read failed", {
      code: "sniff_failed",
      backend,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
