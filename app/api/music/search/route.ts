import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, readQuery, requireUser, unauthorized } from "@/lib/api";
import { searchMusic } from "@/lib/music/providers";

/**
 * GET /api/music/search?q=&provider=&limit=&country=
 *
 * Free-provider catalog search. Server caches 30–60 min keyed by
 * provider+normalized-q+country. Provider timeout is 4 s; on failure we serve
 * stale-then-empty with providerUnavailable. No client-supplied URLs.
 */
export const dynamic = "force-dynamic";

const querySchema = z.object({
  q: z.string().trim().min(2).max(100),
  provider: z.enum(["itunes", "archive", "jamendo", "all"]).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  country: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z]{2}$/)
    .optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicSearch", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, querySchema);
  if (!parsed.ok) return parsed.response;

  const result = await searchMusic(parsed.data.q, {
    provider: parsed.data.provider ?? "all",
    limit: parsed.data.limit ?? 25,
    country: parsed.data.country ?? "us",
  });

  return NextResponse.json(result);
}
