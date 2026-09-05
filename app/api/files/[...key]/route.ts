import { NextRequest, NextResponse } from "next/server";
import { getStoredObject } from "@/lib/storage";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/files/[...key] — streams a locally-stored attachment back to the
 * browser. This serves both non-S3 backends: the local uploads folder and the
 * Postgres file_blobs fallback (serverless hosts with a read-only disk). When
 * S3-compatible storage is configured, attachment URLs point straight at the
 * object store instead and this route is never used. Access is authenticated
 * like every other endpoint.
 *
 * Supports single-range requests so <audio>/<video> scrubbing works without
 * downloading the whole clip.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ key: string[] }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { key } = await ctx.params;
  const joined = key.map(decodeURIComponent).join("/");

  const obj = await getStoredObject(joined);
  if (!obj) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const total = obj.body.byteLength;
  const baseHeaders: Record<string, string> = {
    "Content-Type": obj.contentType,
    "Cache-Control": "private, max-age=31536000, immutable",
    // Keys are unique UUIDs, so the bytes are immutable in practice.
    ETag: `"${Buffer.from(joined).toString("base64url")}-${total}"`,
    "Accept-Ranges": "bytes",
  };

  const range = req.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      let start = match[1] ? Number.parseInt(match[1], 10) : 0;
      let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        return new NextResponse(null, {
          status: 416,
          headers: { ...baseHeaders, "Content-Range": `bytes */${total}` },
        });
      }
      start = Math.max(0, start);
      end = Math.min(end, total - 1);
      const chunk = obj.body.subarray(start, end + 1);
      return new NextResponse(new Uint8Array(chunk), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": String(chunk.byteLength),
        },
      });
    }
  }

  return new NextResponse(new Uint8Array(obj.body), {
    status: 200,
    headers: { ...baseHeaders, "Content-Length": String(total) },
  });
}
