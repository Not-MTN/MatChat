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

  // Adaptive quality: ?quality=low|medium|high|auto
  // For now the same bytes are served (no server transcode yet), but the
  // param is honoured for cache variation and for future low-bitrate
  // derivatives (e.g. audioKey_low). Client also uses it to pick cache bucket.
  const quality = req.nextUrl.searchParams.get("quality");
  const buffer = req.nextUrl.searchParams.get("buffer");

  // If a low/medium derivative exists (audioKey with _<quality> suffix before ext),
  // prefer it when requested. Falls back to original if not found.
  let keyToStream = joined;
  if (quality === "low" || quality === "medium") {
    const dot = joined.lastIndexOf(".");
    const base = dot > 0 ? joined.slice(0, dot) : joined;
    const ext = dot > 0 ? joined.slice(dot) : "";
    const candidate = `${base}_${quality}${ext}`;
    if ((await catalogKeysExist(db, [candidate])).has(candidate)) {
      keyToStream = candidate;
    }
  }

  return streamObject(req, keyToStream, {
    quality: quality ?? undefined,
    aggressive: buffer === "aggressive",
  });
}
