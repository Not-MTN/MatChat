import { NextRequest, NextResponse } from "next/server";
import { MAX_DB_BACKED_UPLOAD_BYTES, maxBytesFor } from "@/lib/constants";
import { fsWritable, newObjectKey, objectUrl, putObject, readS3Config } from "@/lib/storage";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/uploads — stores one file in object storage (never the DB) and
 * returns the metadata the client later attaches to a message.
 *
 * Form fields:
 *   • file     – the binary (required)
 *   • kind     – optional override: photo|video|audio|document|voice|video_message
 *   • width/height/duration – optional intrinsic media metadata (ms for duration)
 *
 * Authorization is required; the caller must be a signed-in participant of the
 * chat they then send to (that second check happens on POST /api/messages).
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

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
  const kind = ["photo", "video", "audio", "voice", "video_message", "document"].includes(kindRaw)
    ? (kindRaw as "photo" | "video" | "audio" | "voice" | "video_message" | "document")
    : undefined;

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  // Effective kind drives the size ceiling.
  const effKind = kind ?? (file.type.startsWith("image/") ? "photo"
    : file.type.startsWith("video/") ? "video"
    : file.type.startsWith("audio/") ? "audio"
    : "document");
  let limit = maxBytesFor(effKind);
  let dbBacked = false;
  if (!readS3Config() && !(await fsWritable())) {
    // No bucket and no writable disk → the Postgres fallback stores the bytes,
    // which is size-capped to keep the database lean.
    dbBacked = true;
    limit = Math.min(limit, MAX_DB_BACKED_UPLOAD_BYTES);
  }
  if (bytes.byteLength > limit) {
    return NextResponse.json(
      {
        error:
          dbBacked && maxBytesFor(effKind) > limit
            ? `File is too large (max ${Math.round(limit / 1024 / 1024)} MB while built-in storage is in use — connect S3/R2 for big files, see docs/FILE_STORAGE_SETUP.md)`
            : `File is too large (max ${Math.round(limit / 1024 / 1024)} MB for this type)`,
      },
      { status: 413 }
    );
  }

  const contentType = file.type || "application/octet-stream";
  const key = newObjectKey(contentType, effKind);

  try {
    await putObject({ key, body: bytes, contentType });
  } catch (err) {
    console.error("upload failed:", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }

  const num = (f: string | null): number | null => {
    if (f === null) return null;
    const n = Number.parseInt(String(f), 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  return NextResponse.json({
    key,
    url: objectUrl(key),
    type: effKind,
    filename: sanitizeName(file.name),
    size: bytes.byteLength,
    mimeType: contentType,
    width: num(typeof form.get("width") === "string" ? (form.get("width") as string) : null),
    height: num(typeof form.get("height") === "string" ? (form.get("height") as string) : null),
    duration: num(typeof form.get("duration") === "string" ? (form.get("duration") as string) : null),
  });
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, "").replace(/[\u0000-\u001f]/g, "").trim();
  return cleaned.length ? cleaned.slice(0, 255) : "file";
}
