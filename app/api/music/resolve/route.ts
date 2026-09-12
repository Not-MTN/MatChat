import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { resolvePlayback } from "@/lib/music/providers";

/**
 * POST /api/music/resolve { provider, trackId }
 *
 * Returns { url, kind, expiresAt, attribution? }. The browser fetches `url`
 * itself — MatChat never streams third-party audio bytes. NO url parameters
 * anywhere on this endpoint family; the server verifies (provider, trackId)
 * against the adapter and only then hands back a URL.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo"]),
  trackId: z.string().trim().min(1).max(64),
  country: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z]{2}$/)
    .optional(),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicResolve", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;

  const resolved = await resolvePlayback(
    parsed.data.provider,
    parsed.data.trackId,
    parsed.data.country ?? "us"
  );
  if (!resolved) {
    return badRequest("Can't resolve that track right now — try another, or send the file instead");
  }
  return NextResponse.json(resolved);
}
