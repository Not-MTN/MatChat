import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getObject, isValidObjectKey, safeServingType } from "@/lib/storage";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { catalogKeysExist } from "@/lib/music/catalog";

/**
 * GET /api/music/files/[...key] — stream catalog media (audio + cover art).
 *
 * Catalog files are shared library content: every signed-in user may read them.
 * That is still an ACL — the key must be referenced by a `music_songs` row, so
 * an unattached or deleted object is 403 to everyone (including its uploader).
 * Private chat attachments keep their own stricter route; this one never
 * serves them.
 */
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ key: string[] }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { key } = await ctx.params;
  const joined = key.map(decodeURIComponent).join("/");
  if (!isValidObjectKey(joined)) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  if (!(await catalogKeysExist(db, [joined])).has(joined)) {
    return forbidden();
  }

  const obj = await getObject(joined);
  if (!obj) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const { contentType, inline } = safeServingType(obj.contentType);

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": inline ? "inline" : "attachment",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
  };

  // Audio players live on byte-range requests (iOS will not seek without them).
  const range = req.headers.get("range");
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (match) {
    const total = obj.body.byteLength;
    const start = match[1] ? Number(match[1]) : 0;
    const requestedEnd = match[2] ? Number(match[2]) : total - 1;
    const end = Math.min(requestedEnd, total - 1);
    if (Number.isFinite(start) && start >= 0 && start < total && end >= start) {
      const slice = obj.body.subarray(start, end + 1);
      return new NextResponse(Buffer.from(slice), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end}/${total}`,
        },
      });
    }
    return new NextResponse(null, { status: 416, headers: { ...baseHeaders, "Content-Range": `bytes */${total}` } });
  }

  return new NextResponse(Buffer.from(obj.body), {
    status: 200,
    headers: { ...baseHeaders, "Content-Length": String(obj.body.byteLength) },
  });
}
