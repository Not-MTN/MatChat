import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isValidObjectKey } from "@/lib/storage";
import { streamObject } from "@/lib/stream-object";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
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

  if (!(await catalogKeysExist(db, [joined])).has(joined)) {
    return forbidden();
  }

  return streamObject(req, joined);
}
