import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/log";
import { can, getPlatformRole } from "@/lib/permissions";
import { listFeatures, setFeatureEnabled } from "@/lib/feature-flags";

/**
 * GET  /api/flags — every flag with its effective value. Needs `staff.read`.
 * PATCH /api/flags — flip one flag. Needs `flags.write`.
 *
 * ── WHY THIS IS NOT UNDER /api/admin ────────────────────────────────────────
 * The flags are read by the app itself during a request (the offline cache, the
 * emoji picker), and those reads go through lib/feature-flags directly — there
 * is no second hop. This route exists only for the staff screen, so it sits at
 * the top level next to the other feature endpoints rather than implying a
 * whole admin namespace that does not exist.
 *
 * ── WHY THE KEY IS VALIDATED AGAINST THE CODE, NOT THE TABLE ────────────────
 * `setFeatureEnabled` returns null for a key that is not in FEATURES, and that
 * becomes a 400 here. Accepting arbitrary keys would let a caller fill the table
 * with rows nothing reads, which is worse than an error: it looks like a config
 * change and does nothing.
 */
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  key: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const role = await getPlatformRole(db, user.id);
  if (!can(role, "staff.read")) return forbidden();

  return NextResponse.json({ flags: await listFeatures(db) });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const role = await getPlatformRole(db, user.id);
  if (!can(role, "flags.write")) return forbidden();

  // Metered per user: a flag toggle is rare, and a loop of them is either a
  // script bug or someone poking a live deployment.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, patchSchema, { reportUnknownKeys: true });
  if (!parsed.ok) return parsed.response;

  const row = await setFeatureEnabled(db, parsed.data.key, parsed.data.enabled, user.id);
  if (!row) return badRequest("Unknown feature flag");

  // One line per flip, because "who turned this off" is the only question a
  // flag ever gets asked after the fact.
  logger.info("feature flag changed", {
    code: "feature_flag_changed",
    flag: row.key,
    enabled: row.enabled,
    actor: user.id,
  });

  return NextResponse.json({ flag: row });
}
