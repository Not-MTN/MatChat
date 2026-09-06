import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getObject, isValidObjectKey, safeServingType } from "@/lib/storage";
import { canReadObjectKey } from "@/lib/queries";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/files/[...key] — streams a stored attachment back to the browser.
 *
 * This is the route used by the local (dev/demo) and Postgres fallback stores.
 * When S3-compatible storage or Vercel Blob is configured, attachment URLs
 * point straight at the object store instead and this route is rarely hit
 * (it still works, by proxying the object, so rows written before a backend was
 * connected keep loading).
 *
 * Being signed in is not sufficient: the caller must be a participant of a chat
 * where the object was actually sent (or be the person who uploaded it and has
 * not sent it yet). See canReadObjectKey for the full rule. Without that check
 * any account could stream any other account's private media by key alone.
 */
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

  if (!(await canReadObjectKey(db, user.id, joined))) {
    // 403 rather than 404: the key space is not a secret we are protecting, the
    // content is, and a distinct status keeps genuine "deleted file" 404s
    // meaningful for the client.
    return forbidden();
  }

  const obj = await getObject(joined);
  if (!obj) return NextResponse.json({ error: "File not found" }, { status: 404 });

  // An SVG served as image/svg+xml from our own origin executes its own
  // <script> with our cookies — stored XSS dressed up as a profile picture.
  // safeServingType downgrades those to an opaque download instead.
  const { contentType, inline } = safeServingType(obj.contentType);

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "private, max-age=31536000, immutable",
    // Belt and braces: without nosniff a browser may ignore the declared type
    // and sniff the bytes back into something executable.
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": inline ? "inline" : "attachment",
    // Nothing served from here should ever run script or embed a frame, even
    // if a future content type slips past the list above.
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
  };

  // iOS audio/video playback issues byte-range requests. Serving full bodies
  // only makes some browsers refuse to start a seekable media player, so honour
  // a simple single `bytes=start-end` range.
  const range = req.headers.get("range");
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (match) {
    const total = obj.body.byteLength;
    const start = match[1] ? Number(match[1]) : 0;
    const requestedEnd = match[2] ? Number(match[2]) : total - 1;
    const end = Math.min(requestedEnd, total - 1);
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < total && end >= start) {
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
    headers: {
      ...baseHeaders,
      "Content-Length": String(obj.body.byteLength),
    },
  });
}
