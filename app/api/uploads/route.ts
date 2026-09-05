import { NextRequest, NextResponse } from "next/server";
import { maxBytesFor } from "@/lib/constants";
import {
  ObjectTooLargeError,
  maxObjectBytes,
  newObjectKey,
  putObject,
  type StorageBackend,
} from "@/lib/storage";
import { requireUser, unauthorized } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";

/** Uploads can carry a video; give the function room instead of the 10s default. */
export const maxDuration = 60;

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
 *   • width/height/duration – optional intrinsic media metadata (ms for duration)
 *
 * Authorization is required; the caller must be a signed-in participant of the
 * chat they then send to (that second check happens on POST /api/messages).
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // Uploads consume storage and bandwidth, so they are capped per user before
  // the (potentially large) body is even read.
  const limited = await enforceLimit(db, "upload", `user:${user.id}`);
  if (limited) return limited;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected a multipart request body" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided in field 'file'" }, { status: 400 });
  }

  const kindRaw = typeof form.get("kind") === "string" ? (form.get("kind") as string) : "";
  const kind = UPLOAD_KINDS.includes(kindRaw) ? (kindRaw as UploadKind) : undefined;

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  // Effective kind drives the size ceiling.
  const effKind: UploadKind =
    kind ?? (file.type.startsWith("image/") ? "photo"
    : file.type.startsWith("video/") ? "video"
    : file.type.startsWith("audio/") ? "audio"
    : "document");

  const limit = await maxObjectBytes(maxBytesFor(effKind));
  if (bytes.byteLength > limit) {
    return NextResponse.json(
      { error: `File is too large (max ${formatLimit(limit)} for this type)` },
      { status: 413 }
    );
  }

  const contentType = file.type || "application/octet-stream";
  const key = newObjectKey(contentType, effKind, user.id);

  let backend: StorageBackend;
  let url: string;
  try {
    const stored = await putObject({ key, body: bytes, contentType });
    backend = stored.backend;
    url = stored.url;
  } catch (err) {
    if (err instanceof ObjectTooLargeError) {
      return NextResponse.json({ error: `File is too large (max ${formatLimit(err.limit)})` }, { status: 413 });
    }
    console.error("upload failed:", err);
    return NextResponse.json(
      { error: "Upload failed — storage is unavailable. Check the STORAGE_*/BLOB_READ_WRITE_TOKEN configuration." },
      { status: 502 }
    );
  }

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
