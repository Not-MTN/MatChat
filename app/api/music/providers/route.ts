import { NextRequest, NextResponse } from "next/server";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { getAdapters } from "@/lib/music/providers";

/**
 * GET /api/music/providers — which catalogs are configured on this server.
 *
 * iTunes + Internet Archive are keyless and always on; Jamendo appears only
 * when JAMENDO_CLIENT_ID is set. The UI uses this to show the real provider
 * chips and an honest "which catalogs do we have" line.
 *
 * audit-limit: exempt — GET of static config derived from env, no DB writes.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const providers = getAdapters()
    .filter((a) => a.id !== "matchat")
    .map((a) => ({ id: a.id, label: a.label, available: a.available }));

  return NextResponse.json({ providers });
}
