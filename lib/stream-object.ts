import { NextRequest, NextResponse } from "next/server";
import { getObjectSlice, safeServingType } from "@/lib/storage";

/**
 * Shared byte-range streaming for the two media routes.
 *
 * Upgraded: supports aggressive buffering hint and quality header so the
 * player can do 320→120 kbps adaptive switching and never stop.
 */

function mediaHeaders(
  rawContentType: string,
  extra: Record<string, string>,
  opts?: { aggressive?: boolean; quality?: string }
): Record<string, string> {
  const { contentType, inline } = safeServingType(rawContentType);
  const cacheControl = opts?.aggressive
    ? "private, max-age=31536000, immutable, stale-while-revalidate=86400"
    : "private, max-age=31536000, immutable";
  return {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": inline ? "inline" : "attachment",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
    ...(opts?.quality ? { "X-Audio-Quality": opts.quality, Vary: "Range, Accept" } : {}),
    ...extra,
  };
}

export async function streamObject(
  req: NextRequest,
  key: string,
  opts?: { quality?: string; aggressive?: boolean }
): Promise<NextResponse> {
  const range = req.headers.get("range");
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  const headerOpts = { aggressive: opts?.aggressive, quality: opts?.quality };

  if (!match) {
    const full = await getObjectSlice(key, 0, null);
    if (!full) return NextResponse.json({ error: "File not found" }, { status: 404 });
    return new NextResponse(Buffer.from(full.body), {
      status: 200,
      headers: mediaHeaders(full.contentType, { "Content-Length": String(full.body.byteLength) }, headerOpts),
    });
  }

  const start = match[1] ? Number(match[1]) : 0;
  if (!Number.isFinite(start) || start < 0) {
    return NextResponse.json({ error: "Bad range" }, { status: 400 });
  }
  const length = match[2] ? Number(match[2]) - start + 1 : null;

  const slice = await getObjectSlice(key, start, length);
  if (!slice) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const { total } = slice;
  if (slice.body.byteLength === 0 || start >= total) {
    return new NextResponse(null, {
      status: 416,
      headers: mediaHeaders(slice.contentType, { "Content-Range": `bytes */${total}` }, headerOpts),
    });
  }

  const end = start + slice.body.byteLength - 1;
  return new NextResponse(Buffer.from(slice.body), {
    status: 206,
    headers: mediaHeaders(
      slice.contentType,
      {
        "Content-Length": String(slice.body.byteLength),
        "Content-Range": `bytes ${start}-${end}/${total}`,
      },
      headerOpts
    ),
  });
}
