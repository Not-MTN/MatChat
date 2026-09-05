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

  return new NextResponse(Buffer.from(obj.body), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(obj.body.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      // Belt and braces: without nosniff a browser may ignore the declared type
      // and sniff the bytes back into something executable.
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": inline ? "inline" : "attachment",
      // Nothing served from here should ever run script or embed a frame, even
      // if a future content type slips past the list above.
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
