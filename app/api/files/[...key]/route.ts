import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getObject, isValidObjectKey, putObject } from "@/lib/storage";
import { streamObject } from "@/lib/stream-object";
import { canReadObjectKey } from "@/lib/queries";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { deriveThumb, parentKeyOfThumb } from "@/lib/media/thumb";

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

  // One bucket per user: mediaStream. Playback issues several byte-range
  // requests per track, so this is deliberately the loosest limit in the
  // table — it exists to stop a runaway loop or a scripted drain, not to
  // ration listening. See LIMITS in lib/rate-limit.ts.
  const limited = await enforceLimit(db, "mediaStream", `user:${user.id}`);
  if (limited) return limited;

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

  // A generated thumbnail key (…<original>.thumb.webp): serve the cached
  // derived object, or derive it now from the authorized original and cache it
  // — the fallback that gives legacy rows thumbnails too (DESIGN_BACKLOG 6.5).
  const thumbParent = parentKeyOfThumb(joined);
  if (thumbParent) {
    const existing = await getObject(joined);
    let body = existing?.body;
    let contentType = existing?.contentType ?? "image/webp";
    if (!body) {
      const original = await getObject(thumbParent);
      const derived = original ? await deriveThumb(original.body) : null;
      if (!derived) return NextResponse.json({ error: "File not found" }, { status: 404 });
      body = new Uint8Array(derived.webp);
      contentType = "image/webp";
      // Best-effort cache fill; a miss simply re-derives on the next request.
      try {
        await putObject({ key: joined, body, contentType });
      } catch {
        /* cache only */
      }
    }
    return new NextResponse(Buffer.from(body), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        // Derived, immutable-per-key art behind an authorized route.
        "Cache-Control": "private, max-age=86400",
      },
    });
  }

  return streamObject(req, joined, {
    aggressive: req.nextUrl.searchParams.get("buffer") === "aggressive",
  });
}
