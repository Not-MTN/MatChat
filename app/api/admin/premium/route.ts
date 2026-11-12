import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, gateTwoStep, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/log";
import { getPlatformRole } from "@/lib/permissions";
import { can } from "@/lib/platform-roles";
import { canGrantPremium, listPremiumGrants, setPremiumEntitlement, type PremiumFailure } from "@/lib/premium";
import { PREMIUM_DURATIONS, PREMIUM_PERKS } from "@/lib/premium-policy";

/**
 * The MatChat Premium staff route: give or take away the paid-for profile look.
 *
 *   GET  /api/admin/premium — the recent changes, and the vocabulary. Needs `premium.grant`.
 *   POST /api/admin/premium — grant (for a duration) or revoke, by @handle.
 *
 * Admins and owners hold `premium.grant`; members hold nothing and get a 403 here.
 * The capability is re-checked inside `setPremiumEntitlement` against a fresh
 * database read, so this route's check is for the sentence the client gets back, not
 * for the security of the write. See lib/premium.ts for the rules the writer applies
 * (no self-grants; one audit row per change).
 */
export const dynamic = "force-dynamic";

const grantSchema = z.object({
  username: z.string().trim().min(1).max(64),
  action: z.enum(["grant", "revoke"]),
  duration: z.enum(["30d", "1y", "lifetime"]).optional(),
  note: z.string().trim().max(300).optional(),
});

const NOT_ALLOWED = "Only admins and owners can give or take away MatChat Premium.";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await canGrantPremium(db, user.id))) return forbidden();

  const log = await listPremiumGrants(db, 50);
  return NextResponse.json({
    log,
    durations: PREMIUM_DURATIONS,
    perks: PREMIUM_PERKS,
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const actorRole = await getPlatformRole(db, user.id);
  if (!can(actorRole, "premium.grant")) {
    return NextResponse.json({ error: NOT_ALLOWED, code: "PREMIUM_FORBIDDEN" }, { status: 403 });
  }

  // Metered with role grants: this write makes another account paid-for-looking, so
  // it fails closed if the counter is unreachable.
  const limited = await enforceLimit(db, "platformGrant", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, grantSchema);
  if (!parsed.ok) return parsed.response;

  const { username, action, duration, note } = parsed.data;
  if (action === "grant" && !duration) {
    return badRequest("Choose how long the grant lasts: 30 days, 1 year or lifetime.");
  }

  const outcome = await setPremiumEntitlement(db, {
    actorId: user.id,
    targetUsername: username,
    action,
    duration,
    note,
  });

  if (!outcome.ok) return failure(outcome.reason, username);

  // One line per change, naming the staff member. `changed: false` (a revoke of an
  // account that had nothing to revoke) writes no row and logs nothing.
  if (outcome.changed) {
    logger.info(`premium ${action === "grant" ? "granted" : "revoked"}: @${username}`, {
      code: "premium_grant",
      actor: user.id,
      target: username,
      action,
      duration: duration ?? null,
    });
  }

  const log = await listPremiumGrants(db, 50);
  return NextResponse.json({
    ok: true,
    changed: outcome.changed,
    target: {
      username,
      active: outcome.active,
      expiresAt: outcome.expiresAt,
    },
    log,
  });
}

function failure(reason: PremiumFailure, username: string) {
  switch (reason) {
    case "unknown-target":
      return notFound(`@${username.replace(/^@+/, "")}`);
    case "forbidden":
      return NextResponse.json({ error: NOT_ALLOWED, code: "PREMIUM_FORBIDDEN" }, { status: 403 });
    case "no-self-edit":
      return badRequest(
        "You cannot give or take away your own MatChat Premium. Ask another admin or owner — the same rule keeps anyone from comping themselves."
      );
    case "bad-duration":
      return badRequest("Choose how long the grant lasts: 30 days, 1 year or lifetime.");
  }
}
