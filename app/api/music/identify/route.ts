import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, unauthorized, gateTwoStep, readQuery, forbidden } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { hasCapability } from "@/lib/permissions";
import { searchTrackInfo } from "@/lib/music/track-lookup";

export const dynamic = "force-dynamic";

/**
 * GET /api/music/identify?title=&artist=&album=&durationMs=
 *
 * "What is this file actually?" — used by the catalog upload form when a
 * file's own names are missing or file residue. Anchors must already be
 * cleaned by the client (lib/music/name-quality.ts): only trustworthy names
 * are worth an outbound search. Returns `{ match: null }` when nothing
 * matched confidently; 503 when the provider itself failed.
 */
const schema = z.object({
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
  album: z.string().trim().max(200).optional(),
  durationMs: z.coerce.number().finite().min(1).max(86_400_000).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  // Same gate as the catalog itself — this endpoint exists for the upload form.
  if (!(await hasCapability(db, user.id, "music.catalog"))) return forbidden();
  const limited = await enforceLimit(db, "musicIdentify", `user:${user.id}`);
  if (limited) return limited;
  const parsed = readQuery(req, schema);
  if (!parsed.ok) return parsed.response;
  const d = parsed.data;
  try {
    const match = await searchTrackInfo({
      title: d.title || undefined,
      artist: d.artist || undefined,
      album: d.album || undefined,
      durationMs: d.durationMs,
    });
    return NextResponse.json({ match }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Lookup service is temporarily unavailable" }, { status: 503 });
  }
}
