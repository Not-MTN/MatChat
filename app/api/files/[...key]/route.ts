import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isValidObjectKey } from "@/lib/storage";
import { streamObject } from "@/lib/stream-object";
import { canReadObjectKey } from "@/lib/queries";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";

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

  return streamObject(req, joined, {
    aggressive: req.nextUrl.searchParams.get("buffer") === "aggressive",
  });
}
