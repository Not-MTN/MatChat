import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { capabilitiesFor, getPlatformRole } from "@/lib/permissions";
import { catalogCounts } from "@/lib/music/catalog";
import { aiConfig } from "@/lib/music/ai";

/**
 * GET /api/music/access — what THIS account can do with the music library, and
 * how big it is.
 *
 * The answer is a capability list, not a boolean. It used to be `{ admin: true }`,
 * which the client then trusted for six different buttons; with a curator/admin/
 * owner ladder the honest shape is "here is what you may do", so the UI and the
 * route are reading the same list rather than the UI guessing at a role name.
 *
 * This endpoint is a DISPLAY AFFORDANCE ONLY — it authorizes nothing. Every
 * mutating route re-reads the role from the database (lib/permissions.ts), because
 * hiding a button is not authorization and a hand-typed `fetch('/api/music/songs',
 * {method:'POST'})` is one request away. It is also why `admin` is kept as a
 * deprecated alias: an older tab that reads `admin` still works, and still cannot
 * do anything it was not allowed to do server-side.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const [role, counts] = await Promise.all([getPlatformRole(db, user.id), catalogCounts(db)]);
  const capabilities = capabilitiesFor(role);
  const ai = aiConfig();

  return NextResponse.json({
    role,
    capabilities,
    /** Can this account write the catalog at all? (Any music capability at all.) */
    admin: capabilities.includes("music.catalog"),
    /** Owner specifically — the only rung that may open the staff panel. */
    owner: role === "owner",
    counts,
    ai: { configured: ai.configured, model: ai.configured ? ai.model : null },
  });
}
