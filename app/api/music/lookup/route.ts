import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, gateTwoStep, readQuery, requireUser, unauthorized } from "@/lib/api";
import { lookupMusic } from "@/lib/music/providers";

/**
 * GET /api/music/lookup?provider=&ids=id1,id2
 *
 * Batch lookup (≤ 20 ids, ≤ 64 chars each). Cache TTL 24 h.
 */
export const dynamic = "force-dynamic";

const querySchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo"]),
  ids: z.string().trim().min(1).max(20 * 65),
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

  const limited = await enforceLimit(db, "musicLookup", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, querySchema);
  if (!parsed.ok) return parsed.response;

  const ids = parsed.data.ids
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 64)
    .slice(0, 20);
  if (ids.length === 0) return badRequest("ids must list at least one track id");

  const items = await lookupMusic(parsed.data.provider, ids, parsed.data.country ?? "us");
  return NextResponse.json({ items });
}
