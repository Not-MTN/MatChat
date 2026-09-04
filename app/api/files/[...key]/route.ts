import { NextRequest, NextResponse } from "next/server";
import { localObject } from "@/lib/storage";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/files/[...key] — streams a locally-stored attachment back to the
 * browser. This is the dev/demo backend only: when S3-compatible storage is
 * configured, attachment URLs point straight at the object store instead and
 * this route is never used. Access is authenticated like every other endpoint.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ key: string[] }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { key } = await ctx.params;
  const joined = key.map(decodeURIComponent).join("/");

  const obj = await localObject(joined);
  if (!obj) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const fs = await import("node:fs/promises");
  try {
    const data = await fs.readFile(obj.path);
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": contentTypeForKey(joined),
        "Content-Length": String(data.byteLength),
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}

/** Coarse type mapping from the key's extension (the dev backend only). */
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
