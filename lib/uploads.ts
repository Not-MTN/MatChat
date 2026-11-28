import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { uploadIntents } from "@/db/schema";
import type { Db } from "./db";
import { MAX_UPLOAD_BYTES, UPLOAD_INTENT_TTL_MS, maxBytesFor, type AttachmentKind } from "./constants";
import {
  isParticipant,
} from "./queries";
import {
  activeBackend,
  chooseBlobStore,
  deleteObject,
  getObject,
  isValidObjectKey,
  maxObjectBytes,
  newObjectKey,
  noteBlobStoreFailure,
  objectUrl,
  poolConfigured,
  putObject,
  poolForKind,
  recordBlobWrite,
  songsBlobConfigured,
  storeForKey,
  storeRefForKey,
  type BlobStoreId,
  type StorageBackend,
} from "./storage";
import { KEY_PREFIX_PATTERN, isAvatarKey } from "./blob-stores";
import {
  directUploadAvailable,
  presignUploadUrl,
  retypeStoredObject,
  sniffStoredObject,
  statStoredObject,
  type PresignedUpload,
} from "./upload-direct";
import { hasCapability } from "./permissions";
import { deriveThumb, isThumbableImage, thumbKeyFor } from "./media/thumb";
import { logger } from "./log";

/**
 * The upload lifecycle, as a row.
 *
 * Every accepted upload has an `upload_intents` row from the moment its key is
 * minted until it is either attached to a message or deleted. That one fact buys
 * four properties the old fire-and-forget flow did not have:
 *
 *   1. **Nothing becomes referenceable without a record of who may reference
 *      it.** Keys are minted here (lib/storage.ts `newObjectKey`, which embeds
 *      the uploader), never supplied by the client, and the table is the
 *      allowlist `assertAttachmentsReferenceable` consults. Without it, pointing
 *      an attachment at somebody else's key was enough to be granted read access
 *      to that object — the key→attachment→chat chain went the wrong way.
 *   2. **A size claim becomes a measurement.** `size` in a request is a
 *      statement; completion asks the store what actually landed and refuses the
 *      upload when it exceeds the ceiling for that kind. `MAX_UPLOAD_BYTES` is
 *      enforced on bytes, not on a header.
 *   3. **The type is verified, not trusted.** A declared `image/png` whose bytes
 *      sniff as HTML is refused at completion, which is what keeps /api/files
 *      from handing the browser something it would render.
 *   4. **Abandoned uploads are garbage-collectable.** A `pending` row past its
 *      TTL is exactly what the cleanup job removes — object first, row second.
 *      Without the row, an interrupted 200 MB upload is an object nobody can
 *      identify as garbage.
 *
 * Backends that cannot presign (local disk, the Postgres store) keep the
 * existing proxied `POST /api/uploads` path: `presignUploadUrl` returns null and
 * `grantFor` says `"proxy"`. The bytes then stream through the function — which
 * the platform caps, but which is fine for the small files a local development
 * server actually sees. Both paths write the same row and go through the same
 * verification, so there is one security model to reason about, not two.
 */

export type UploadIntentRow = typeof uploadIntents.$inferSelect;

/**
 * How long a `pending` upload may live — the shared TTL in lib/constants.ts, which
 * is the same number the cleanup job's own "unfinished regardless of expiry" rule
 * uses. Two copies of that constant in two modules is how a row ends up deleted
 * before the object it points at, or never at all.
 */
export const PENDING_UPLOAD_TTL_MS = UPLOAD_INTENT_TTL_MS;

/**
 * How long a *completed, not yet attached* upload survives. Sending the message
 * is a separate request, so the object must outlive the upload by more than a
 * request: a tab that spends a minute choosing a caption must not have its file
 * collected mid-sentence.
 */
export const COMPLETED_UPLOAD_TTL_MS = 24 * 60 * 60_000;

/** Kinds a client may name. Mirrors the attachment kinds the message schema accepts. */
export const UPLOAD_KINDS = [
  "photo",
  "video",
  "audio",
  "voice",
  "video_message",
  "document",
  "sticker",
  "gif",
  "avatar",
] as const satisfies readonly AttachmentKind[];

export function isUploadKind(value: unknown): value is AttachmentKind {
  return typeof value === "string" && (UPLOAD_KINDS as readonly string[]).includes(value);
}

export type UploadGrant =
  | { mode: "presigned"; upload: PresignedUpload; intentId: string; objectKey: string }
  | { mode: "proxy"; intentId: string; objectKey: string };

/** Raised for every rejection here; `status` is what the route answers with. */
export class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** The only kinds the songs store may ever hold — the catalog's two slots. */
const SONGS_STORE_KINDS: AttachmentKind[] = ["audio", "photo"];

/**
 * Authorize and resolve the store an upload's bytes should be addressed to.
 *
 * The songs store is opt-in PER UPLOAD and the decision is made HERE, on the
 * server, from the session — never from a key the client names:
 *
 *   • Only a caller holding the `music.catalog` capability (the same one the
 *     catalog write route enforces) may address bytes there. A member who
 *     asks for "songs" is refused, because a chat attachment that landed in
 *     the songs store would sit behind a different ACL than the read path of
 *     the message it is attached to.
 *   • Only the two kinds a catalog song can hold (audio, cover image).
 *
 * When the songs store is not configured (dev/demo, or a deployment that has
 * not connected it yet) the target degrades to the primary chain — the same
 * "works everywhere" rule the rest of the upload path follows — so a catalog
 * upload still lands somewhere the music route can play it.
 */
export async function authorizeUploadStore(params: {
  db: Db;
  userId: string;
  kind: AttachmentKind;
  requested: BlobStoreId | null;
}): Promise<BlobStoreId> {
  if (params.requested !== "songs") {
    // Ordinary uploads are filed by KIND into their pool (photos, videos,
    // audio, files) — never by what the client names — and a pool with no
    // store of its own is the primary chain, exactly as before pools existed.
    const pool = poolForKind(params.kind);
    return poolConfigured(pool) ? pool : "primary";
  }
  if (!SONGS_STORE_KINDS.includes(params.kind)) {
    throw new UploadError(400, "Only audio and cover-image uploads can target the songs store", "bad_store_kind");
  }
  if (!(await hasCapability(params.db, params.userId, "music.catalog"))) {
    throw new UploadError(403, "You can't upload to the songs store", "store_forbidden");
  }
  if (!songsBlobConfigured()) {
    logger.warn("upload targeted the songs store, which is not configured — using the primary chain", {
      code: "songs_store_fallback",
    });
    return "primary";
  }
  return "songs";
}

/**
 * The declared (client-claimed) type is only ever a *hint*: it refines a sniff
 * that is genuinely ambiguous and labels formats without a magic number. The
 * rule lives in one place so the presigned path and the proxied path cannot
 * drift apart — a different answer from each would mean files whose type depends
 * on which network route they took.
 */
export function resolveContentType(declared: string, sniffed: string | null): string {
  const safeDeclared = (declared || "").split(";")[0].trim().toLowerCase();
  if (sniffed === "video/webm" && safeDeclared.startsWith("audio/")) return "audio/webm";
  if (sniffed === "video/mp4" && safeDeclared.startsWith("audio/")) return "audio/mp4";
  if (sniffed) return sniffed;
  // Unrecognised bytes may not claim to be media: that claim is exactly what
  // makes a browser try to render them inline.
  if (safeDeclared && !safeDeclared.startsWith("image/") && !safeDeclared.startsWith("video/")) {
    return safeDeclared;
  }
  return "application/octet-stream";
}

/** Media families a kind may hold; a mismatch is a mislabelled or hostile file. */
function kindAcceptsType(kind: AttachmentKind, type: string): boolean {
  switch (kind) {
    case "photo":
    case "avatar":
    case "sticker":
    case "gif":
      return type.startsWith("image/");
    case "video":
    case "video_message":
      return type.startsWith("video/");
    case "audio":
    case "voice":
      return type.startsWith("audio/") || type === "video/webm";
    case "document":
      return true;
  }
}

const ceilingCache = new Map<string, { v: number; at: number }>();
const CEILING_CACHE_MS = 60_000;

/** Ceiling that applies to this upload: the smaller of the product limit and the
 *  backend's own cap, so a 200 MB intent is never minted against a 4 MB store.
 *  Cached for 60s to avoid repeated backend probes on bulk uploads. */
export async function ceilingFor(kind: AttachmentKind): Promise<number> {
  const now = Date.now();
  const cached = ceilingCache.get(kind);
  if (cached && now - cached.at < CEILING_CACHE_MS) return cached.v;
  const v = await maxObjectBytes(maxBytesFor(kind));
  ceilingCache.set(kind, { v, at: now });
  return v;
}

/**
 * A byte count for a human message. Rounded only when the number is big enough
 * that rounding cannot say "0" about a file that exists: "max 0 KB" told a user
 * their 70-byte upload was over a zero-byte limit, which reads as a broken
 * server rather than a rejected file.
 */
export function formatLimit(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb >= 1) return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
  const kb = bytes / 1024;
  if (kb >= 1) return `${Math.round(kb)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

/**
 * Step 1 — authorise an upload and mint its key.
 *
 * `chatId` is optional but *checked when present*: an upload is cheap to grant
 * and expensive to police afterwards, so a caller who names a chat they are not
 * in is refused here rather than being allowed to park bytes against it.
 */
export async function beginUpload(params: {
  db: Db;
  userId: string;
  kind: AttachmentKind;
  filename?: string | null;
  /** Byte length the client believes it has. Advisory: only used to fail fast. */
  declaredSize?: number | null;
  declaredType?: string | null;
  chatId?: string | null;
  /**
   * Address this upload to the songs store instead of the primary chain.
   * Re-checked server-side by authorizeUploadStore — a client that names it
   * without the music.catalog capability is refused, never granted a key.
   */
  store?: BlobStoreId | null;
  /**
   * The intent whose presigned PUT the store just refused. Its store is
   * skipped for this and the next few minutes of uploads, so a full (or
   * broken) store overflows to the next one in its pool instead of failing
   * the same user twice. Owner-checked; anything else is ignored.
   */
  retryOf?: string | null;
}): Promise<{ intent: UploadIntentRow; grant: UploadGrant; maxBytes: number }> {
  const { db, userId, kind } = params;

  // Store first: the capability + kind gate decides the ceiling and the key
  // prefix, and it must run before any byte is allowed to move.
  const store = await authorizeUploadStore({ db, userId, kind, requested: params.store ?? null });

  const declared = Number(params.declaredSize ?? 0);
  // A pool-store object lives in a real object store, so the product ceiling
  // stands on its own; the 4 MB Postgres cap applies only to the fallback
  // chain, where the bytes actually land when no pool store is connected.
  const limit = store === "primary" ? await ceilingFor(kind) : maxBytesFor(kind);
  if (Number.isFinite(declared) && declared > 0 && declared > limit) {
    throw new UploadError(
      413,
      `File is too large (max ${formatLimit(limit)} for this type)`,
      "too_large"
    );
  }

  if (params.chatId) {
    // A DM/group/channel membership check, not a "chat exists" check: this is
    // the point where an attacker could start filling storage in a room they can
    // see but may not post to.
    const member = await isParticipant(db, params.chatId, userId);
    if (!member) throw new UploadError(403, "You are not a member of this chat", "not_a_member");
  }

  const refused = await refusedStoreOf(db, userId, params.retryOf ?? null);

  const contentType = (params.declaredType || "").split(";")[0].trim().toLowerCase();
  // Which store of the pool has room for `declared` bytes — decided here, once,
  // because the presigned URL below can only ever point at one store. The key
  // extension follows the *kind*, matching the proxied route, so both paths
  // produce keys of the same shape — and the key's first segment names the
  // exact store the bytes are addressed to (photos/, videos2/, attachments/).
  const target =
    (await chooseBlobStore(store, Number.isFinite(declared) && declared > 0 ? declared : 0, {
      db,
      exclude: refused ? [refused] : undefined,
    })) ?? store;
  const objectKey = newObjectKey(contentType || "application/octet-stream", kind, userId, target);

  const now = Date.now();
  const [intent] = await db
    .insert(uploadIntents)
    .values({
      userId,
      chatId: params.chatId ?? null,
      objectKey,
      maxSize: limit,
      expectedType: contentType || null,
      status: "pending",
      storage: store === "songs" ? "songs" : store !== "primary" ? "blob" : await activeStorageName(),
      expiresAt: new Date(now + PENDING_UPLOAD_TTL_MS),
      updatedAt: new Date(now),
    })
    .returning();

  const presigned = await presignUploadUrl({
    key: objectKey,
    // A presigned PUT with a signed Content-Type is what stops the client from
    // storing a different type than the one we approved.
    contentType: contentType || "application/octet-stream",
    maxSizeBytes: limit,
  });

  const grant: UploadGrant = presigned
    ? { mode: "presigned", upload: presigned, intentId: intent.id, objectKey }
    : { mode: "proxy", intentId: intent.id, objectKey };

  return { intent, grant, maxBytes: limit };
}

const activeStorageName = activeBackend;

/**
 * The store behind a presigned PUT the browser reports as refused. The intent
 * is retired (its bytes never arrived, so the cleanup sweep has nothing to
 * wait for) and its store is put on cooldown for this process, so the
 * replacement key — and everyone else's next uploads — go to the next store
 * in the pool. Only the intent's owner can say so, and only about a pending
 * one; every other case is ignored rather than trusted.
 */
async function refusedStoreOf(db: Db, userId: string, intentId: string | null) {
  if (!intentId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(intentId)) return null;
  const [row] = await db.select().from(uploadIntents).where(eq(uploadIntents.id, intentId)).limit(1);
  if (!row || row.userId !== userId || row.status !== "pending") return null;
  await markFailed(db, row.id);
  const ref = storeRefForKey(row.objectKey);
  noteBlobStoreFailure(ref, "error");
  logger.warn("presigned upload was refused by its store — routing the retry to the next store", {
    code: "upload_store_refused",
    store: `${ref.pool}#${ref.index}`,
  });
  return ref;
}

/**
 * Step 2 — verify what landed, and only then call it an upload.
 *
 * Idempotent by construction: a second call for a row already `completed` (or
 * `attached`) returns the same metadata without re-reading the object, so a
 * client that retries after a lost response cannot double-charge the size
 * ceiling, and the cleanup job can run this same code when it re-checks a row.
 */
export async function completeUpload(params: {
  db: Db;
  userId: string;
  intentId: string;
}): Promise<CompletedUpload> {
  const { db, userId, intentId } = params;
  const rows = await db
    .select()
    .from(uploadIntents)
    .where(and(eq(uploadIntents.id, intentId), eq(uploadIntents.userId, userId)))
    .limit(1);
  const intent = rows[0];
  if (!intent) throw new UploadError(404, "Upload not found", "not_found");

  if (intent.status === "completed" || intent.status === "attached") {
    return metadataFor(intent, intent.detectedType ?? intent.expectedType ?? "application/octet-stream");
  }
  if (intent.status === "failed" || intent.status === "expired") {
    throw new UploadError(410, "This upload expired. Try again.", "expired");
  }
  if (Date.now() > intent.expiresAt.getTime()) {
    await markFailed(db, intent.id);
    throw new UploadError(410, "This upload expired. Try again.", "expired");
  }

  // Key-scoped on purpose: an intent whose key belongs to the songs store can
  // only be verified when the songs store is tokenised, and a primary intent
  // only when the original store is.
  const backend = directUploadAvailable(intent.objectKey);
  if (!backend) {
    // Proxied backends verify bytes as they stream in (POST /api/uploads writes
    // the completed row itself); a completion call for them is a no-op lookup.
    const fresh = await db.select().from(uploadIntents).where(eq(uploadIntents.id, intent.id)).limit(1);
    const row = fresh[0] ?? intent;
    if (row.status === "pending") {
      throw new UploadError(400, "Upload has not finished", "pending");
    }
    return metadataFor(row, row.detectedType ?? row.expectedType ?? "application/octet-stream");
  }

  // Stat + sniff in parallel — both are independent reads of the stored object.
  // For S3/Blob this shaves one round-trip off the critical path.
  const [stat, sniffed] = await Promise.all([
    statStoredObject(backend, intent.objectKey),
    sniffStoredObject(backend, intent.objectKey),
  ]);

  if (!stat || stat.size <= 0) {
    throw new UploadError(400, "No bytes arrived at that address yet", "not_uploaded");
  }
  if (stat.size > intent.maxSize) {
    await removeIntentObject(db, intent);
    throw new UploadError(
      413,
      `File is too large (${formatLimit(stat.size)}; max ${formatLimit(intent.maxSize)})`,
      "too_large"
    );
  }

  const contentType = resolveContentType(intent.expectedType ?? "", sniffed);
  if (sniffed === null && !intent.expectedType) {
    throw new UploadError(400, "Could not identify this file", "unverifiable");
  }
  if (!kindAcceptsType(intentKind(intent), contentType)) {
    await removeIntentObject(db, intent);
    throw new UploadError(
      415,
      `That file is not a ${intentKind(intent)} (it looks like ${contentType})`,
      "wrong_type"
    );
  }

  const retyped = await retypeStoredObject(backend, intent.objectKey, contentType);
  if (!retyped.ok) {
    logger.warn("stored object metadata could not be corrected", {
      code: "upload_retype_failed",
      reason: retyped.reason,
    });
  }

  // The flip to `completed` is the one moment a derived thumbnail is made: the
  // bytes are confirmed and in the store, and the colour it yields is written
  // with the flip so retries stay pure row reads.
  const dominantColor = await ensureImageVariants(intent.objectKey, contentType);

  const now = new Date();
  const [updated] = await db
    .update(uploadIntents)
    .set({
      status: "completed",
      actualSize: stat.size,
      detectedType: contentType,
      dominantColor,
      expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
      updatedAt: now,
    })
    // Still pending: a racing duplicate call finds nothing to flip and does not
    // charge the store's usage ledger a second time.
    .where(and(eq(uploadIntents.id, intent.id), eq(uploadIntents.status, "pending")))
    .returning();

  // A presigned upload never passed through putObject, so this is where the
  // usage ledger learns what actually landed in the store (measured, not
  // declared). Advisory: the response does not wait on it.
  if (updated && backend === "blob") void recordBlobWrite(storeRefForKey(intent.objectKey), stat.size, db);

  return metadataFor(updated ?? { ...intent, status: "completed", actualSize: stat.size, detectedType: contentType, dominantColor }, contentType);
}

export type CompletedUpload = ReturnType<typeof metadataFor>;

/**
 * Step 1½ — resolve WHERE a proxied upload's bytes must land.
 *
 * A reusable intent always wins over the requested store: the intent's key was
 * minted (and gated) at init time, and re-routing its bytes somewhere else
 * would split one upload across two addresses.
 */
export async function proxiedUploadTarget(params: {
  db: Db;
  userId: string;
  intentId: string | null;
  contentType: string;
  effKind: AttachmentKind;
  size: number;
  /** Address a fresh key to the songs store (same server-side gate as init). */
  store?: BlobStoreId | null;
}): Promise<
  | { ok: true; key: string; limit: number; intentId: string | null }
  | { ok: false; status: number; error: string; code: string }
> {
  const intent = await reusableProxiedIntent(params.db, params.userId, params.intentId);
  const store = await authorizeUploadStore({
    db: params.db,
    userId: params.userId,
    kind: params.effKind,
    requested: params.store ?? null,
  });
  const limit = intent
    ? intent.maxSize
    : store !== "primary"
      ? maxBytesFor(params.effKind)
      : await maxObjectBytes(maxBytesFor(params.effKind));
  if (params.size > limit) {
    return {
      ok: false,
      status: 413,
      error: `File is too large (max ${formatLimit(limit)} for this type)`,
      code: "too_large",
    };
  }
  if (intent) {
    const kind = intentKind(intent);
    if (!kindAcceptsType(kind, params.contentType)) {
      return {
        ok: false,
        status: 415,
        error: `That file is not a ${kind} (it looks like ${params.contentType})`,
        code: "wrong_type",
      };
    }
    return { ok: true, key: intent.objectKey, limit, intentId: intent.id };
  }
  // The exact size is known here, so the store with room for it is chosen
  // before a byte is written; putObject still walks the rest of the pool if
  // that store refuses after all.
  const target = (await chooseBlobStore(store, params.size, { db: params.db })) ?? store;
  return {
    ok: true,
    key: newObjectKey(params.contentType, params.effKind, params.userId, target),
    limit,
    intentId: null,
  };
}

export async function reusableProxiedIntent(
  db: Db,
  userId: string,
  intentId: string | null
): Promise<UploadIntentRow | null> {
  if (
    !intentId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(intentId)
  ) {
    return null;
  }
  const [row] = await db
    .select()
    .from(uploadIntents)
    .where(eq(uploadIntents.id, intentId))
    .limit(1);
  if (!row || row.userId !== userId) return null;
  if (row.status !== "pending" && row.status !== "completed") return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}

function metadataFor(intent: UploadIntentRow, contentType: string) {
  const kind = intentKind(intent);
  void kind;
  return {
    intentId: intent.id,
    key: intent.objectKey,
    url: objectUrl(intent.objectKey),
    type: kind,
    size: intent.actualSize ?? 0,
    mimeType: contentType,
    storage: intent.storage as StorageBackend,
    /** Generated image variants — null for non-images and legacy rows. */
    thumbUrl: (intent.objectKey && isThumbableImage(contentType) ? objectUrl(thumbKeyFor(intent.objectKey)) : null) as string | null,
    dominantColor: intent.dominantColor ?? null,
  };
}

/**
 * Generate (once) the derived thumbnail of an image upload and return its
 * dominant colour (DESIGN_BACKLOG 6.5). Called at the moment the upload flips
 * to `completed` — never on the retry path, where completion is a pure row
 * read (the colour lives on the intent row precisely so retries need not
 * re-measure anything). A missing thumb at serve time is not fatal either —
 * /api/files derives on demand — so this never blocks or fails a completion;
 * at worst a row shows the original until it does.
 */
async function ensureImageVariants(
  objectKey: string,
  contentType: string,
): Promise<string | null> {
  if (!isThumbableImage(contentType)) return null;
  const thumbKey = thumbKeyFor(objectKey);
  try {
    const original = await getObject(objectKey);
    if (!original) return null;
    const derived = await deriveThumb(original.body);
    if (!derived) return null;
    await putObject({ key: thumbKey, body: new Uint8Array(derived.webp), contentType: "image/webp" });
    return derived.dominantColor;
  } catch (err) {
    logger.warn("thumbnail derivation failed — rows fall back to the original", {
      code: "thumb_derive_failed",
      err,
    });
    return null;
  }
}

const INTENT_KIND_RE = new RegExp(`^${KEY_PREFIX_PATTERN}\\/([a-z_]+)\\/`);

function intentKind(intent: UploadIntentRow): AttachmentKind {
  const m = INTENT_KIND_RE.exec(intent.objectKey);
  const found = m ? (UPLOAD_KINDS as readonly string[]).find((k) => k === m[1]) : undefined;
  return (found as AttachmentKind | undefined) ?? "document";
}

export async function recordProxiedUpload(params: {
  db: Db;
  intentId?: string | null;
  userId: string;
  objectKey: string;
  chatId?: string | null;
  maxSize: number;
  contentType: string;
  size: number;
}): Promise<void> {
  const { db } = { db: params.db };
  const now = new Date();
  // Same flip-time variant pass as the direct path (see completeUpload): the
  // thumb is derived once, now, and its colour is written with the flip.
  const dominantColor = await ensureImageVariants(params.objectKey, params.contentType);
  if (params.intentId) {
    const completed = await db
      .update(uploadIntents)
      .set({
        status: "completed",
        actualSize: params.size,
        detectedType: params.contentType,
        dominantColor,
        expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(uploadIntents.id, params.intentId),
          eq(uploadIntents.userId, params.userId),
          eq(uploadIntents.objectKey, params.objectKey)
        )
      )
      .returning({ id: uploadIntents.id });
    if (completed.length > 0) return;
  }
  // The key itself is the authority on which store the bytes were addressed
  // to — the proxied route writes with the intent's key and no store argument,
  // so a songs key must still record "songs" here, not the primary backend.
  await db
    .insert(uploadIntents)
    .values({
      userId: params.userId,
      chatId: params.chatId ?? null,
      objectKey: params.objectKey,
      maxSize: params.maxSize,
      expectedType: params.contentType,
      status: "completed",
      actualSize: params.size,
      detectedType: params.contentType,
      dominantColor,
      storage: storeForKey(params.objectKey) === "songs" ? "songs" : (await activeStorageName()),
      expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
      updatedAt: now,
    })
    .onConflictDoNothing();
}

async function markFailed(db: Db, id: string): Promise<void> {
  await db.update(uploadIntents).set({ status: "expired", updatedAt: new Date() }).where(eq(uploadIntents.id, id));
}

async function removeIntentObject(db: Db, intent: UploadIntentRow): Promise<void> {
  try {
    await deleteObject(intent.objectKey);
  } catch (err) {
    logger.warn("could not delete a rejected upload", {
      code: "upload_reject_delete_failed",
      error: err instanceof Error ? err.message : String(err),
    });
  }
  await db.update(uploadIntents).set({ status: "failed", updatedAt: new Date() }).where(eq(uploadIntents.id, intent.id));
}

export async function consumableIntents(
  db: Db,
  userId: string,
  keys: string[]
): Promise<{ ok: string[]; rejected: string[] }> {
  const ok: string[] = [];
  const rejected: string[] = [];
  const unique = Array.from(new Set(keys.filter(Boolean)));
  if (unique.length === 0) return { ok, rejected };

  const rows = await db
    .select()
    .from(uploadIntents)
    .where(and(inArray(uploadIntents.objectKey, unique), eq(uploadIntents.userId, userId)));
  const byKey = new Map(rows.map((r) => [r.objectKey, r]));
  for (const key of unique) {
    const row = byKey.get(key);
    const referenceable =
      !!row &&
      (row.status === "attached" ||
        (row.status === "completed" && row.expiresAt.getTime() > Date.now()));
    if (referenceable) ok.push(key);
    else rejected.push(key);
  }
  return { ok, rejected };
}

export async function retainDraftObjects(db: Db, userId: string, keys: string[]): Promise<void> {
  const unique = Array.from(new Set(keys.filter((k): k is string => !!k)));
  if (unique.length === 0) return;
  await db
    .update(uploadIntents)
    .set({ expiresAt: new Date(Date.now() + COMPLETED_UPLOAD_TTL_MS), updatedAt: new Date() })
    .where(
      and(
        inArray(uploadIntents.objectKey, unique),
        eq(uploadIntents.userId, userId),
        eq(uploadIntents.status, "completed")
      )
    );
}

export async function markIntentsAttached(db: Db, userId: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const now = new Date();
  await db
    .update(uploadIntents)
    .set({ status: "attached", attachedAt: now, updatedAt: now })
    .where(
      and(
        inArray(uploadIntents.objectKey, keys),
        eq(uploadIntents.userId, userId),
        inArray(uploadIntents.status, ["completed", "attached"])
      )
    );
}

/**
 * The catalog's version of `markIntentsAttached`: a song row now references
 * these objects, so their 24-hour "completed, never attached" TTL must stop
 * counting — otherwise the cleanup sweep would delete a live catalog song's
 * bytes a day after it was added.
 *
 * Key-scoped rather than user-scoped, on purpose: `verifyCatalogUpload` is
 * key-scoped (one staff member may attach a completed upload another staff
 * member made), and `upload_intents.object_key` is UNIQUE, so a key names
 * exactly the row that may be flipped. The status guard matches
 * `markIntentsAttached` — only `completed`/`attached` rows are touched; a
 * pending or failed upload can never be promoted into "attached" here.
 */
export async function markCatalogUploadsAttached(db: Db, keys: string[]): Promise<void> {
  const unique = Array.from(new Set(keys.filter((k): k is string => !!k)));
  if (unique.length === 0) return;
  const now = new Date();
  await db
    .update(uploadIntents)
    .set({ status: "attached", attachedAt: now, updatedAt: now })
    .where(and(inArray(uploadIntents.objectKey, unique), inArray(uploadIntents.status, ["completed", "attached"])));
}

export async function assertAttachmentsReferenceable(
  db: Db,
  userId: string,
  attachments: { key?: string | null }[]
): Promise<void> {
  const keys = Array.from(new Set(attachments.map((a) => a.key).filter((k): k is string => !!k)));
  if (keys.length === 0) return;
  for (const key of keys) {
    if (!isValidObjectKey(key)) throw new UploadError(400, "Invalid attachment reference", "bad_key");
  }
  const { ok } = await consumableIntents(db, userId, keys);
  if (ok.length === keys.length) return;

  const missing = keys.filter((k) => !ok.includes(k));
  const readable = await db
    .select({ key: uploadIntents.objectKey })
    .from(uploadIntents)
    .where(and(inArray(uploadIntents.objectKey, missing), eq(uploadIntents.userId, userId)));
  const covered = new Set(readable.map((r) => r.key));
  const stillMissing = missing.filter((k) => !covered.has(k) && !isAvatarKey(k));
  if (stillMissing.length === 0) return;

  const { canReadObjectKey } = await import("./queries");
  for (const key of stillMissing) {
    if (await canReadObjectKey(db, userId, key)) continue;
    throw new UploadError(403, "That attachment is not yours to send", "foreign_object");
  }
}

export async function keysWithLiveIntent(db: Db, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db
    .select({ key: uploadIntents.objectKey })
    .from(uploadIntents)
    .where(and(inArray(uploadIntents.objectKey, keys), gt(uploadIntents.expiresAt, new Date())));
  return new Set(rows.map((r) => r.key));
}

export async function limitsForClient() {
  const kinds = UPLOAD_KINDS;
  const out: Record<string, number> = {};
  for (const kind of kinds) out[kind] = await ceilingFor(kind);
  return { limits: out, hardMax: MAX_UPLOAD_BYTES.video, direct: directUploadAvailable() };
}

export async function countIntentsBy(db: Db, status: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(uploadIntents)
    .where(eq(uploadIntents.status, status));
  return Number(row?.n ?? 0);
}
