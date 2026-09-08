import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, unauthorized, readQuery, notFound } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { assertRenderableImageUrl } from "@/lib/link-preview";
import { safeServingType, sniffContentType } from "@/lib/storage";

/**
 * GET /api/links/image?url=… — the proxy that lets a preview show a remote image.
 *
 * ── WHY THE IMAGE COMES THROUGH US AT ALL ────────────────────────────────────
 * The obvious implementation is `<img src="https://the-other-site/foo.png">` in
 * the preview card. That tells the site who is looking at it: their IP, their
 * user agent, and the fact that they are logged in to MatChat reading a
 * particular message — a tracking pixel, installed by our own UI, on every
 * preview. Serving the bytes from our origin with `referrerpolicy` irrelevant
 * removes the disclosure, and it is also where a size cap, a timeout and a
 * content-type sniff can live.
 *
 * ── THE URL IS NOT TRUSTED BECAUSE IT CAME FROM OUR OWN STORE ────────────────
 * The stored `imageUrl` was validated when the page was fetched. This route is
 * separately reachable — someone can paste any URL into a query string — so the
 * same guard runs here (scheme, port, resolved address) and a private target is
 * a 404 rather than a peek inside the network.
 *
 * ── SNIFF, DO NOT BELIEVE ────────────────────────────────────────────────────
 * The declared type is a claim. Bytes are checked for a real image signature and
 * only raster images are inlined; SVG goes back as a download, because an inline
 * SVG is a script tag with a file extension, and this response carries our
 * origin. Anything unrecognised is a 404 — a broken thumbnail is not worth
 * becoming a sandbox escape, and there is nothing to show anyway.
 *
 * ── NO DETAILS IN THE FAILURE ────────────────────────────────────────────────
 * Timeouts, DNS answers, redirects and internal ports all collapse to "not
 * found". This endpoint is reachable by any signed-in account and the difference
 * between two failure messages is how a network map gets drawn.
 */

export const dynamic = "force-dynamic";

/** A preview thumbnail is small or it is not a thumbnail. */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5_000;

const querySchema = z.object({ url: z.string().min(8).max(2048) });

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // Every preview image is one outbound fetch *and* up to 2 MB of egress, and an
  // <img> is the one element a browser will happily load in bulk while scrolling.
  // The ceiling is set from the UI: a chat page shows at most a handful of
  // previews, each one image, and the react-query cache means a re-render does
  // not re-request — so 120/minute is far above scrolling and well above the
  // line-rate case this exists to stop.
  const limited = await enforceLimit(db, "linkImage", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, querySchema);
  if (!parsed.ok) return parsed.response;

  try {
    await assertRenderableImageUrl(parsed.data.url);
  } catch {
    return notFound("Image");
  }

  let response: Response;
  try {
    response = await fetch(parsed.data.url, {
      redirect: "follow",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "image/png,image/jpeg,image/webp,image/gif;q=0.8,*/*;q=0.3" },
    });
  } catch {
    return notFound("Image");
  }
  if (!response.ok) return notFound("Image");

  const declared = response.headers.get("content-type") ?? "";
  if (!/^image\//i.test(declared) && !/^application\/octet-stream/i.test(declared)) {
    return notFound("Image");
  }

  const capped = await readCapped(response.body, MAX_IMAGE_BYTES);
  if (!capped) return notFound("Image");

  const sniffed = sniffContentType(capped);
  if (!sniffed || !sniffed.startsWith("image/")) return notFound("Image");
  const serving = safeServingType(sniffed);
  if (!serving.inline) return notFound("Image");

  // `capped.buffer` because Next's BodyInit typing wants an ArrayBuffer, and the
  // view we built is exactly that long (no shared/grown buffer behind it).
  return new NextResponse(capped.buffer as ArrayBuffer, {
    headers: {
      "Content-Type": serving.contentType,
      "Content-Length": String(capped.byteLength),
      // Cached by the browser for a day, privately; `immutable` is safe because
      // the URL carries the target, so a changed picture means a different URL.
      "Cache-Control": "private, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      // Defence in depth: this is user-directed content from an arbitrary host,
      // and the fetcher is the last thing standing between it and the DOM.
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

/** Read at most `max` bytes; null when the body is empty, oversized or broken. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (!total) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
