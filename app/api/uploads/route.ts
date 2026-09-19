import { logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { MAX_ANY_UPLOAD_BYTES, maxBytesFor } from "@/lib/constants";
import {
  ObjectTooLargeError,
  maxObjectBytes,
  putObject,
  sniffContentType,
  type StorageBackend,
} from "@/lib/storage";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { proxiedUploadTarget, recordProxiedUpload } from "@/lib/uploads";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";

/** Uploads can carry a video; give the function room instead of the 10s default. */
export const maxDuration = 60;

/**
 * Bodies above this are reported as "too large" when the runtime itself
 * refuses to parse them, rather than as malformed multipart.
 */
const MIN_LIKELY_TOO_LARGE = 4 * 1024 * 1024;

/**
 * POST /api/uploads — stores one file in object storage (never in a message row)
 * and returns the metadata the client later attaches to a message.
 *
 * The backend is chosen automatically (S3 → Vercel Blob → local disk → the
 * Postgres fallback table), so this endpoint works with no storage account
 * connected. See lib/storage.ts for the precedence and the size ceiling that
 * comes with each backend.
 *
 * Form fields:
 *   • file     – the binary (required)
 *   • kind     – optional override: photo|video|audio|document|voice|video_message|avatar
 *   • store    – optional: "songs" addresses the bytes to the second Vercel
 *                Blob store. A REQUEST, not a grant: proxiedUploadTarget
 *                re-checks the caller's music.catalog capability and the kind
 *                before minting a key, and degrades to the primary chain when
 *                the songs store is not configured.
 *   • width/height/duration – optional intrinsic media metadata (ms for duration)
 *
 * Authorization is required; the caller must be a signed-in participant of the
 * chat they then send to (that second check happens on POST /api/messages).
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // Uploads consume storage and bandwidth, so they are capped per user before
  // the (potentially large) body is even read.
  const limited = await enforceLimit(db, "upload", `user:${user.id}`);
  if (limited) return limited;

  // A body that overruns the platform's request cap makes formData() throw
  // before we can weigh the file ourselves, so check the declared length first
  // and answer with a truthful 413 instead of a confusing "not multipart" 400.
  const declaredLength = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > 0) {
    const hardCap = await maxObjectBytes(MAX_ANY_UPLOAD_BYTES);
    if (declaredLength > hardCap) {
      return NextResponse.json(
        { error: `File is too large (max ${formatLimit(hardCap)})` },
        { status: 413 }
      );
    }
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // The runtime also refuses bodies past its own cap, which surfaces here as
    // a parse failure. If the client announced a sizeable body, that — not a
    // malformed request — is overwhelmingly the cause, so say so truthfully.
    if (Number.isFinite(declaredLength) && declaredLength > MIN_LIKELY_TOO_LARGE) {
      return NextResponse.json(
        { error: "File is too large to upload" },
        { status: 413 }
      );
    }
    return NextResponse.json({ error: "Expected a multipart request body" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided in field 'file'" }, { status: 400 });
  }

  const kindRaw = typeof form.get("kind") === "string" ? (form.get("kind") as string) : "";
  const kind = UPLOAD_KINDS.includes(kindRaw) ? (kindRaw as UploadKind) : undefined;

  // "songs" is the only store a client may name; anything else is ignored so a
  // stale or hostile value degrades to the primary chain rather than 400ing.
  const storeRaw = typeof form.get("store") === "string" ? (form.get("store") as string) : "";
  const store = storeRaw === "songs" ? ("songs" as const) : null;

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  /*
   * Decide the real content type from the BYTES, not from what the client said.
   *
   * `file.type` is attacker-controlled: an SVG (which can carry script) can
   * claim to be image/png, and the claim would otherwise be what we store, what
   * /api/files serves, and what the <img> tag trusts. Sniffing first means the
   * stored type describes the actual file.
   *
   * The declared type is still used, but only to refine a sniff that is
   * genuinely ambiguous (WebM holds both audio and video) or to label formats
   * with no magic number of their own (plain text, most documents).
   */
  const declared = (file.type || "").split(";")[0].trim().toLowerCase();
  const sniffed = sniffContentType(bytes);

  let contentType: string;
  if (sniffed === "video/webm" && declared.startsWith("audio/")) {
    // WebM carries both audio-only and audio+video; the client's declared type
    // tells us which one this is.
    contentType = "audio/webm";
  } else if (sniffed === "video/mp4" && declared.startsWith("audio/")) {
    // iOS Safari records voice notes as an audio-only MP4/AAC file. It shares
    // the ISO-BMFF signature with video, so trust the declared audio type here
    // or the file would be stored as video and become unplayable for everyone.
    contentType = "audio/mp4";
  } else if (sniffed) {
    contentType = sniffed;
  } else if (declared && !declared.startsWith("image/") && !declared.startsWith("video/")) {
    // Unrecognised bytes cannot be claimed as media — that claim is exactly
    // what would make a browser try to render them.
    contentType = declared;
  } else {
    contentType = "application/octet-stream";
  }

  // Effective kind follows the verified type, so the size ceiling cannot be
  // widened by mislabelling a video as a document.
  const effKind: UploadKind =
    contentType.startsWith("image/") && contentType !== "image/svg+xml"
      ? kind === "avatar"
        ? "avatar"
        : "photo"
      : contentType.startsWith("video/")
        ? kind === "video_message"
          ? "video_message"
          : "video"
        : contentType.startsWith("audio/")
          ? kind === "voice"
            ? "voice"
            : "audio"
          : "document";

  // When the client pre-registered this upload with /api/uploads/init, the
  // bytes must land at — and the response must quote — the key that intent
  // already minted and bound to this user. Minting a fresh one here used to
  // leave the completed intent row pointing at a key nobody wrote while the
  // key handed to the client had no row at all, which is exactly what made
  // the music catalog's "has this upload finished?" check (by key) reject
  // every song file, and left the real object invisible to the attach/GC
  // bookkeeping. Size and kind are re-decided against the intent, mirroring
  // what /api/uploads/complete enforces on the direct path.
  const intentIdRaw = form.get("intentId");
  const intentId = typeof intentIdRaw === "string" && intentIdRaw ? intentIdRaw : null;

  const target = await proxiedUploadTarget({
    db,
    userId: user.id,
    intentId,
    contentType,
    effKind,
    size: bytes.byteLength,
    store,
  });
  if (!target.ok) {
    return NextResponse.json({ error: target.error, code: target.code }, { status: target.status });
  }
  const { key, limit } = target;

  let backend: StorageBackend;
  let url: string;
  try {
    const stored = await putObject({ key, body: bytes, contentType, db });
    backend = stored.backend;
    url = stored.url;
  } catch (err) {
    if (err instanceof ObjectTooLargeError) {
      return NextResponse.json({ error: `File is too large (max ${formatLimit(err.limit)})` }, { status: 413 });
    }
    logger.error("proxied upload failed", err, { code: "upload_failed" });
    // The whole cause chain — Drizzle wraps the driver error, so the top-level
    // message is only "Failed query: ..." and says nothing about the reason.
    const { errorChainText } = await import("@/lib/storage");
    const msg = errorChainText(err);

    if (/code=42P01/.test(msg) || /(?:relation|table) .*file_objects.* does not exist/i.test(msg)) {
      return NextResponse.json(
        { error: "Upload failed — database storage is not ready. Run the latest DB migrations (file_objects) or connect Blob/S3 storage." },
        { status: 502 }
      );
    }
    if (/DATABASE_URL is not set/i.test(msg)) {
      return NextResponse.json(
        { error: "Upload failed — DATABASE_URL is not configured, so the fallback store is unavailable. Set it, or connect Blob/S3 storage." },
        { status: 502 }
      );
    }
    // Anything else: keep the generic guidance but include the underlying
    // reason, so a deployment problem is diagnosable from the UI instead of
    // requiring server logs.
    return NextResponse.json(
      {
        error:
          "Upload failed — every storage backend is unavailable right now. Check the database and any STORAGE_*/BLOB_READ_WRITE_TOKEN configuration (for Vercel Blob, BLOB_ACCESS must match your store's public/private mode).",
        detail: msg.slice(0, 500),
      },
      { status: 502 }
    );
  }

  // Record the outcome on the intent row (or create a completed one) BEFORE this
  // response returns: POST /api/messages checks that every attachment key was
  // uploaded by the sender, and a row written after the reply would race that
  // check and reject a message whose file had in fact arrived.
  await recordProxiedUpload({
    db,
    // The intent the target resolved to — null when there was none to use, so
    // a stale or foreign intentId can never quietly no-op the row update and
    // leave the stored object unrecorded.
    intentId: target.intentId,
    userId: user.id,
    objectKey: key,
    maxSize: limit,
    contentType,
    size: bytes.byteLength,
  }).catch((err) => {
    // A bookkeeping failure must not lose an upload that already succeeded; the
    // object is then only reachable through the pre-existing legacy path and is
    // swept by the global orphan pass.
    logger.error("upload intent bookkeeping failed", err, { code: "upload_intent_bookkeeping_failed" });
  });

  const num = (f: string | null): number | null => {
    if (f === null) return null;
    const n = Number.parseInt(String(f), 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  return NextResponse.json({
    key,
    url,
    backend,
    type: effKind,
    filename: sanitizeName(file.name),
    size: bytes.byteLength,
    mimeType: contentType,
    width: num(typeof form.get("width") === "string" ? (form.get("width") as string) : null),
    height: num(typeof form.get("height") === "string" ? (form.get("height") as string) : null),
    duration: num(typeof form.get("duration") === "string" ? (form.get("duration") as string) : null),
  });
}

/**
 * GET /api/uploads — the limits and active backend, so the client can warn
 * before starting a big upload instead of after it fails.
 */
// The backend/limits depend on runtime env (S3/Blob set in production, local
// disk in dev), so this must never be pre-rendered at build time.
export const dynamic = "force-dynamic";

export async function GET() {
  const { activeBackend } = await import("@/lib/storage");
  const backend = await activeBackend();
  const { maxObjectBytes: cap } = await import("@/lib/storage");
  return NextResponse.json({
    backend,
    limits: {
      photo: await cap(maxBytesFor("photo")),
      video: await cap(maxBytesFor("video")),
      audio: await cap(maxBytesFor("audio")),
      voice: await cap(maxBytesFor("voice")),
      video_message: await cap(maxBytesFor("video_message")),
      document: await cap(maxBytesFor("document")),
      avatar: await cap(maxBytesFor("avatar")),
    },
  });
}

const UPLOAD_KINDS = ["photo", "video", "audio", "voice", "video_message", "document", "avatar"];

type UploadKind = "photo" | "video" | "audio" | "voice" | "video_message" | "document" | "avatar";

function formatLimit(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return `${mb >= 1 ? Math.round(mb) : (bytes / 1024).toFixed(0) + " KB"}${mb >= 1 ? " MB" : ""}`;
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, "").replace(/[\u0000-\u001f]/g, "").trim();
  return cleaned.length ? cleaned.slice(0, 255) : "file";
}
