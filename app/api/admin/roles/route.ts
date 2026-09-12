import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, gateTwoStep, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/log";
import {
  can,
  getPlatformRole,
  listGrants,
  listStaff,
  setPlatformRole,
  type GrantFailure,
} from "@/lib/permissions";
import { GRANTABLE_ROLES, PLATFORM_ROLES } from "@/lib/platform-roles";

/**
 * The staff route: who holds platform power, and how they got it.
 *
 *   GET  /api/admin/roles — the roster and the grant log. Needs `staff.read`.
 *   POST /api/admin/roles — grant or revoke a role. Needs `platform.grant` (owner).
 *
 * ── WHY THE ACTOR'S ROLE IS READ HERE AND AGAIN DEEPER DOWN ─────────────────
 * The capability check below is for the message the client gets back. The real
 * enforcement is inside `setPlatformRole` (lib/permissions.ts), which re-reads the
 * actor from the database and applies the rest of the policy: no self-edits, never
 * the last owner, one audit row per change. Two checks is not redundancy for its
 * own sake — the route's version can answer "you are an admin, only owners can do
 * this" kindly, and the inner version is the one that cannot be forgotten by the
 * next person to add a handler to this file.
 *
 * ── WHY THE TARGET IS A HANDLE, NOT AN ID ───────────────────────────────────
 * `users.username` is what an operator can read, verify against a profile, and
 * quote to somebody else; a UUID is none of those. It is also the difference
 * between "resolve the person I mean" and "trust the id the client supplied", so
 * the identifier that decides WHO gets power never comes from a caller who is
 * supposed to be asking for it.
 *
 * ── WHY REVOKING IS A ROLE VALUE AND NOT ITS OWN VERB ────────────────────────
 * One mutation, one endpoint, one audit path. `role: "member"` is the revoke — it
 * cannot be typoed into an upgrade, and a second route would need to re-derive the
 * same last-owner guard from scratch.
 */
export const dynamic = "force-dynamic";

const grantSchema = z.object({
  username: z.string().trim().min(1).max(64),
  role: z.enum(PLATFORM_ROLES),
  note: z.string().trim().max(300).optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const role = await getPlatformRole(db, user.id);
  if (!can(role, "staff.read")) return forbidden();

  const [staff, log] = await Promise.all([listStaff(db), listGrants(db, 50)]);
  return NextResponse.json({
    me: { role, canGrant: can(role, "platform.grant") },
    staff,
    log,
    /** The vocabulary the panel offers, from the ladder rather than the UI. */
    grantable: GRANTABLE_ROLES,
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const actorRole = await getPlatformRole(db, user.id);
  if (!can(actorRole, "platform.grant")) {
    return NextResponse.json(
      {
        error:
          actorRole === "member"
            ? "Only the app owner can manage staff roles."
            : "Admins cannot hand out roles — that is the owner's alone.",
        code: "GRANT_FORBIDDEN",
      },
      { status: 403 }
    );
  }

  // Metered like the credential endpoints: this is the write that makes another
  // account powerful, so it fails closed if the counter is unreachable.
  const limited = await enforceLimit(db, "platformGrant", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, grantSchema);
  if (!parsed.ok) return parsed.response;

  const { username, role, note } = parsed.data;
  const action = role === "member" ? "revoke" : "grant";
  const outcome = await setPlatformRole(db, { actorId: user.id, targetUsername: username, role, action, note });

  if (!outcome.ok) return failure(outcome.reason, username);

  // A line per change, naming the operator: the database says who HAS power, the
  // log says who gave it, and a deployment owner needs to be able to ask the
  // second question after the fact. `changed: false` writes no row and logs
  // nothing — a no-op is not an event.
  if (outcome.changed) {
    logger.info(`platform role ${action}ed: @${username} → ${role}`, {
      code: "platform_grant",
      actor: user.id,
      target: username,
      role,
      action,
    });
  }

  const [staff, log] = await Promise.all([listStaff(db), listGrants(db, 50)]);
  return NextResponse.json({
    ok: true,
    changed: outcome.changed,
    target: { username, role: outcome.role },
    staff,
    log,
  });
}

/**
 * Every refusal in one place, so the client can show an operator why instead of a
 * bare 403. The wording matters here: "unknown target" and "no self-edits" are the
 * two answers people otherwise misread as a bug in the button.
 */
function failure(reason: GrantFailure, username: string) {
  switch (reason) {
    case "unknown-target":
      return notFound(`@${username.replace(/^@+/, "")}`);
    case "forbidden":
      return forbidden();
    case "not-a-staff-role":
      return badRequest("Choose a staff role to grant, or select Member to revoke one.");
    case "no-self-edit":
      return badRequest(
        "You cannot change your own role. Ask another owner — this keeps the last owner from being locked out, by you or by anyone."
      );
    case "last-owner":
      return NextResponse.json(
        {
          error: "That account is the only owner. Promote someone else to owner first, then you can change this one.",
          code: "LAST_OWNER",
        },
        { status: 409 }
      );
    case "unchanged":
      return badRequest("That account already holds that role.");
  }
}
