import { NextRequest, NextResponse } from "next/server";
import { getObjectSlice, safeServingType } from "@/lib/storage";

/**
 * Shared byte-range streaming for the two media routes.
 *
 * This lives in one place because it used to live in two. The music route and
 * the attachment route each carried their own copy of the same range logic and
 * the same header block, and they drifted: both fetched the whole object and
 * sliced it in memory, which on a hosted Postgres turns every seek into a full
 * table row crossing the wire. Fixing that twice, in two files that have to
 * agree about what a correct 206 looks like, is how the next copy of this bug
 * gets written. So there is one implementation now.
 *
 * Authorization is NOT done here — the caller has already proved the reader is
 * allowed to see this key. This function only answers the byte-range question.
 */

/**
 * Headers every media response carries.
 *
 * An SVG served as image/svg+xml from our own origin runs its own <script> with
 * our cookies — stored XSS dressed up as a profile picture — so
 * `safeServingType` downgrades those to an opaque download. `nosniff` stops a
 * browser ignoring that verdict, and the sandboxed CSP means nothing served
 * from here can ever run script or embed a frame even if a future content type
 * slips past the list.
 */
function mediaHeaders(rawContentType: string, extra: Record<string, string>): Record<string, string> {
  const { contentType, inline } = safeServingType(rawContentType);
  return {
    "Content-Type": contentType,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": inline ? "inline" : "attachment",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
    ...extra,
  };
}

/**
 * Serve `key`, honouring a single `bytes=start-end` range when the client asks
 * for one. iOS will not start a seekable media player without range support,
 * and audio players issue a fresh range request on every seek.
 *
 * Only the requested bytes are ever read out of storage — see getObjectSlice
 * for why that is the whole point of this module.
 */
export async function streamObject(req: NextRequest, key: string): Promise<NextResponse> {
  const range = req.headers.get("range");
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;

  // No range: the whole object, read once.
  if (!match) {
    const full = await getObjectSlice(key, 0, null);
    if (!full) return NextResponse.json({ error: "File not found" }, { status: 404 });
    return new NextResponse(Buffer.from(full.body), {
      status: 200,
      headers: mediaHeaders(full.contentType, { "Content-Length": String(full.body.byteLength) }),
    });
  }

  const start = match[1] ? Number(match[1]) : 0;
  if (!Number.isFinite(start) || start < 0) {
    return NextResponse.json({ error: "Bad range" }, { status: 400 });
  }
  // An omitted end means "to the end of the object", which is a null length.
  const length = match[2] ? Number(match[2]) - start + 1 : null;

  const slice = await getObjectSlice(key, start, length);
  if (!slice) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const { total } = slice;
  // A start past the end, or a range the store could not satisfy, comes back as
  // an empty body with an honest total — that is the 416 case, and the total is
  // what the client needs in order to re-ask correctly.
  if (slice.body.byteLength === 0 || start >= total) {
    return new NextResponse(null, {
      status: 416,
      headers: mediaHeaders(slice.contentType, { "Content-Range": `bytes */${total}` }),
    });
  }

  const end = start + slice.body.byteLength - 1;
  return new NextResponse(Buffer.from(slice.body), {
    status: 206,
    headers: mediaHeaders(slice.contentType, {
      "Content-Length": String(slice.body.byteLength),
      "Content-Range": `bytes ${start}-${end}/${total}`,
    }),
  });
}
