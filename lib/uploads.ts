import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { uploadIntents } from "@/db/schema";
import type { Db } from "./db";
import { MAX_UPLOAD_BYTES, UPLOAD_INTENT_TTL_MS, maxBytesFor, type AttachmentKind } from "./constants";
import {
  isParticipant,
} from "./queries";
import {
  activeBackend,
  deleteObject,
  isValidObjectKey,
  maxObjectBytes,
  newObjectKey,
  objectUrl,
  type StorageBackend,
} from "./storage";
import {
  directUploadAvailable,
  presignUploadUrl,
  retypeStoredObject,
  sniffStoredObject,
  statStoredObject,
  type PresignedUpload,
} from "./upload-direct";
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

/** Ceiling that applies to this upload: the smaller of the product limit and the
 *  backend's own cap, so a 200 MB intent is never minted against a 4 MB store. */
export async function ceilingFor(kind: AttachmentKind): Promise<number> {
  return maxObjectBytes(maxBytesFor(kind));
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
}): Promise<{ intent: UploadIntentRow; grant: UploadGrant; maxBytes: number }> {
  const { db, userId, kind } = params;

  const declared = Number(params.declaredSize ?? 0);
  const limit = await ceilingFor(kind);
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

  const contentType = (params.declaredType || "").split(";")[0].trim().toLowerCase();
  // The key extension follows the *kind*, matching the proxied route, so both
  // paths produce keys of the same shape.
  const objectKey = newObjectKey(contentType || "application/octet-stream", kind, userId);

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
      storage: (await activeStorageName()),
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

  const backend = directUploadAvailable();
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

  const stat = await statStoredObject(backend, intent.objectKey);
  if (!stat || stat.size <= 0) {
    throw new UploadError(400, "No bytes arrived at that address yet", "not_uploaded");
  }
  if (stat.size > intent.maxSize) {
    // The object is removed instead of being left for the sweep: it is already
    // known to be unacceptable, and keeping it costs the deployment real money
    // until the next hourly run.
    await removeIntentObject(db, intent);
    throw new UploadError(
      413,
      `File is too large (${formatLimit(stat.size)}; max ${formatLimit(intent.maxSize)})`,
      "too_large"
    );
  }

  // Sniff the stored bytes. The declared type only refines an ambiguous sniff,
  // exactly as in the proxied path, so `image/png` naming an HTML file dies here
  // rather than being stored, served and rendered.
  const sniffed = await sniffStoredObject(backend, intent.objectKey);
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

  // Correct the object's own label to the type we measured (see
  // retypeStoredObject for why only S3 needs it). A failure here is a log line,
  // not a rejected upload: the bytes are good, and the read path does not trust
  // this label anyway.
  const retyped = await retypeStoredObject(backend, intent.objectKey, contentType);
  if (!retyped.ok) {
    logger.warn("stored object metadata could not be corrected", {
      code: "upload_retype_failed",
      reason: retyped.reason,
    });
  }

  const now = new Date();
  const [updated] = await db
    .update(uploadIntents)
    .set({
      status: "completed",
      actualSize: stat.size,
      detectedType: contentType,
      // The window in which the message may be sent; see COMPLETED_UPLOAD_TTL_MS.
      expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
      updatedAt: now,
    })
    .where(eq(uploadIntents.id, intent.id))
    .returning();

  return metadataFor(updated ?? { ...intent, status: "completed", actualSize: stat.size, detectedType: contentType }, contentType);
}

export type CompletedUpload = ReturnType<typeof metadataFor>;

/**
 * Step 1½ — resolve WHERE a proxied upload's bytes must land.
 *
 * The contract the direct path has always had: the client PUTs to the address
 * init signed, which is the intent's key, so the key the client ends up holding
 * is exactly the key the completed row records. The proxied path (POST
 * /api/uploads) used to break that contract by minting a *fresh* key for bytes
 * that arrived with an intentId: the row was completed under the init's key —
 * an object nobody ever wrote — while the object the client was told about had
 * no row at all. Every key-based lookup then missed it: the music catalog's
 * verifyCatalogUpload (which is why adding a song failed with "That file hasn't
 * finished uploading" on every proxy-mode deployment), consumableIntents, the
 * attach transition, and the orphan sweep's in-flight protection.
 *
 * This function restores the invariant in one place, for the route and the
 * verify harness to share: with a usable intent, the bytes land at the intent's
 * key under the intent's ceiling, and the same intent row is the one completed;
 * without one (no intentId, or one that is not usable) the upload behaves as a
 * client that posted straight to /api/uploads always has — a fresh key and a
 * freshly inserted completed row.
 */
export async function proxiedUploadTarget(params: {
  db: Db;
  userId: string;
  /** The intentId the client says it got from /api/uploads/init, if any. */
  intentId: string | null;
  /** The content type the route sniffed from the actual bytes. */
  contentType: string;
  /** The kind the route derived from those bytes (kind folder + ceiling). */
  effKind: AttachmentKind;
  size: number;
}): Promise<
  | { ok: true; key: string; limit: number; intentId: string | null }
  | { ok: false; status: number; error: string; code: string }
> {
  const intent = await reusableProxiedIntent(params.db, params.userId, params.intentId);

  // The ceiling is the one recorded on the intent (exactly what completion
  // enforces on the direct path); a keyless upload gets the kind's usual cap.
  const limit = intent ? intent.maxSize : await maxObjectBytes(maxBytesFor(params.effKind));
  if (params.size > limit) {
    return {
      ok: false,
      status: 413,
      error: `File is too large (max ${formatLimit(limit)} for this type)`,
      code: "too_large",
    };
  }

  if (intent) {
    // Same rule the direct path's completion applies: a key minted for one
    // media family must not be completed by bytes of another. Without this, a
    // "photo" intent could park an HTML file under attachments/photo/.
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

  return {
    ok: true,
    key: newObjectKey(params.contentType, params.effKind, params.userId),
    limit,
    intentId: null,
  };
}

/**
 * The intent a proxied upload may land in, if the client named one and it is
 * still usable.
 *
 * "Usable" means ours (the row's user must match — a foreign intentId must
 * never steer our bytes at somebody else's key, which embeds that user as the
 * uploader), alive (pending, or already completed for a retry after a lost
 * response — re-storing the same bytes at the same key is the idempotent
 * answer completeUpload gives), and inside its window. Anything else —
 * attached (the object is part of somebody's message; overwriting a sent
 * attachment from under it must stay impossible), failed, expired, or past
 * its expiry — belongs to the sweep or to a message, so the upload falls back
 * to a fresh key and a fresh row instead.
 */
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

/** The metadata a client needs to attach this object to a message. */
function metadataFor(intent: UploadIntentRow, contentType: string) {
  const kind = intentKind(intent);
  void kind;
  return {
    intentId: intent.id,
    key: intent.objectKey,
    /** Relative for the authorized read route, absolute for a public CDN. */
    url: objectUrl(intent.objectKey),
    type: kind,
    size: intent.actualSize ?? 0,
    mimeType: contentType,
    storage: intent.storage as StorageBackend,
  };
}

/**
 * The kind is not a column, so it is recovered from the key prefix
 * (`attachments/<kind>/…`) that `newObjectKey` wrote. Deriving it from the key
 * rather than from a client field means the ceiling, the served URL and the
 * message bubble can never disagree with the object itself.
 */
function intentKind(intent: UploadIntentRow): AttachmentKind {
  const m = /^attachments\/([a-z_]+)\//.exec(intent.objectKey);
  const found = m ? (UPLOAD_KINDS as readonly string[]).find((k) => k === m[1]) : undefined;
  return (found as AttachmentKind | undefined) ?? "document";
}

/**
 * Record the outcome of a *proxied* upload (POST /api/uploads), so both paths
 * produce the same row shape and the same guarantees for authorization and GC.
 */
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
  if (params.intentId) {
    const completed = await db
      .update(uploadIntents)
      .set({
        status: "completed",
        actualSize: params.size,
        detectedType: params.contentType,
        expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
        updatedAt: now,
      })
      // objectKey is part of the match on purpose: the row this completes must
      // be the one bound to the key the bytes actually landed at, never some
      // other row the id happens to name.
      .where(
        and(
          eq(uploadIntents.id, params.intentId),
          eq(uploadIntents.userId, params.userId),
          eq(uploadIntents.objectKey, params.objectKey)
        )
      )
      .returning({ id: uploadIntents.id });
    if (completed.length > 0) return;
    // No row matched — the intent vanished mid-flight (the sweep won a race
    // with an upload that was still in progress). Fall through and record the
    // object that DID land, so stored bytes are never left without a row.
  }
  // No pre-created intent (a client that posted straight to /api/uploads): insert
  // the completed row so the object is referenceable and collectable.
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
      storage: await activeStorageName(),
      expiresAt: new Date(now.getTime() + COMPLETED_UPLOAD_TTL_MS),
      updatedAt: now,
    })
    .onConflictDoNothing();
}

/** Terminal state for a row whose window closed; the object goes with it. */
async function markFailed(db: Db, id: string): Promise<void> {
  await db.update(uploadIntents).set({ status: "expired", updatedAt: new Date() }).where(eq(uploadIntents.id, id));
}

/** Delete the object AND the row for an upload that can never be accepted. */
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

/**
 * Attach an object to a message: the transition the authorization chain depends
 * on. Returns the keys the sender is allowed to reference; a key that is not
 * theirs (or not theirs to read) is refused by the caller, which is what closes
 * the "attach somebody else's object, gain read access to it" hole.
 */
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
    // A `completed` row is only usable inside its window, because the object may
    // already have been collected once it closes. An `attached` row is a file
    // that is in somebody's message: its life is bound to that message, not to a
    // TTL, so re-referencing it (sending the same photo to a second chat) keeps
    // working after the window has passed.
    const referenceable =
      !!row &&
      (row.status === "attached" ||
        (row.status === "completed" && row.expiresAt.getTime() > Date.now()));
    if (referenceable) ok.push(key);
    else rejected.push(key);
  }
  return { ok, rejected };
}

/**
 * Keep a draft's uploaded-but-unsent objects alive.
 *
 * A draft that references an object must stop the cleanup job from collecting
 * that object before the draft is sent or dropped. Rather than a new terminal
 * status (which would need its own GC rule and a "released" transition back),
 * the draft borrows the existing `completed` window: every autosave rewrites
 * `expiresAt` to now + `COMPLETED_UPLOAD_TTL_MS`, so while the composer is
 * being used the object stays put, and the moment the draft stops being saved
 * — it was sent (the normal `markIntentsAttached` path takes over), cleared, or
 * simply abandoned — the object ages out on the ordinary 24-hour window.
 *
 * Only `completed` rows are renewed: an `attached` object is already bound to a
 * message and must not have its clock touched here, and a `pending`/`expired`
 * row is not a valid reference to renew.
 */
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

/** Point the rows at the message that consumed them, so they outlive the TTL. */
export async function markIntentsAttached(db: Db, userId: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const now = new Date();
  await db
    .update(uploadIntents)
    .set({ status: "attached", attachedAt: now, updatedAt: now })
    // `expiresAt` is deliberately left alone: an `attached` row is excluded from
    // the prune query by status, and the object it points at is reclaimed by the
    // attachment-deletion path instead. Rewriting the column to "never" would be
    // a second, weaker GC rule to keep in sync for no benefit.
    .where(
      and(
        inArray(uploadIntents.objectKey, keys),
        eq(uploadIntents.userId, userId),
        inArray(uploadIntents.status, ["completed", "attached"])
      )
    );
}

/**
 * The gate for every client-supplied attachment key.
 *
 * Rules, in order:
 *   • an avatar key is public by design (it is rendered next to every message),
 *     so it needs no intent row;
 *   • a key this user uploaded (and that has not expired) may be referenced;
 *   • anything else is refused. In particular, a key the caller merely *learned*
 *     — from a log, a leaked message export, or a guess — cannot be laundered
 *     into an attachment of their own, which is how the read-authorization chain
 *     could previously be turned into a grant.
 *
 * Legacy rows (uploaded before intents existed) keep working through the
 * attachment chain itself: they are already attached to a message, and
 * re-checking that the sender can read their own chat is exactly what
 * `canReadObjectKey` does, so forwarding and editing are unaffected.
 */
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
  // Avatars, and objects already attached to one of THIS user's chats (the
  // forward path, and every pre-intent upload).
  const readable = await db
    .select({ key: uploadIntents.objectKey })
    .from(uploadIntents)
    .where(and(inArray(uploadIntents.objectKey, missing), eq(uploadIntents.userId, userId)));
  const covered = new Set(readable.map((r) => r.key));
  const stillMissing = missing.filter((k) => !covered.has(k) && !k.startsWith("attachments/avatar/"));
  if (stillMissing.length === 0) return;

  const { canReadObjectKey } = await import("./queries");
  for (const key of stillMissing) {
    if (await canReadObjectKey(db, userId, key)) continue;
    throw new UploadError(403, "That attachment is not yours to send", "foreign_object");
  }
}

/**
 * Which of `keys` are still covered by a live upload intent.
 *
 * The orphan sweep needs this to stand down: an object uploaded sixty seconds ago
 * and not yet attached to a message is *in flight*, not garbage — `attachments`
 * says nothing about it, so without this check the sweep would eat the file the
 * user is still choosing a caption for. The grace period on the sweep reduces how
 * often that could happen; it cannot prevent it, which is why the intent row, not
 * the clock, is the authority.
 */
export async function keysWithLiveIntent(db: Db, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db
    .select({ key: uploadIntents.objectKey })
    .from(uploadIntents)
    .where(and(inArray(uploadIntents.objectKey, keys), gt(uploadIntents.expiresAt, new Date())));
  return new Set(rows.map((r) => r.key));
}

/** Small helper for routes: the ceiling they should quote to the client. */
export async function limitsForClient() {
  const kinds = UPLOAD_KINDS;
  const out: Record<string, number> = {};
  for (const kind of kinds) out[kind] = await ceilingFor(kind);
  return { limits: out, hardMax: MAX_UPLOAD_BYTES.video, direct: directUploadAvailable() };
}

/** Count of rows in a state — used by the verify harness to assert GC effects. */
export async function countIntentsBy(db: Db, status: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(uploadIntents)
    .where(eq(uploadIntents.status, status));
  return Number(row?.n ?? 0);
}
