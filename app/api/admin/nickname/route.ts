import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, gateTwoStep, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/log";
import { setStaffNickname, type NicknameFailure } from "@/lib/permissions";
import { STAFF_NICKNAME_MAX } from "@/lib/platform-roles";

/**
 * POST /api/admin/nickname — set or clear a staff nickname: the public credit
 * shown under songs and playlists in the shared catalog ("Added by DJ Lina").
 *
 * The policy is not here — it lives in setStaffNickname (lib/permissions.ts),
 * the one writer of the column, exactly as setPlatformRole is the one writer
 * of platform_role:
 *
 *   • a staff member may set or clear their OWN nickname (a curator picks
 *     their own DJ name);
 *   • the owner may set or clear ANYONE's — including a former staff member
 *     whose catalog work still credits them;
 *   • nobody else writes it, and a plain member has no nickname to set.
 *
 * Nicknames are case-insensitively unique and capped at STAFF_NICKNAME_MAX;
 * an empty value clears. Like the roles route, the target is a @handle, never
 * a client-supplied id, so the identifier that decides WHO gets relabelled is
 * one an operator can verify against a profile.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  /** Omit (or null) for your own nickname. */
  username: z.string().trim().min(1).max(64).optional(),
  /** The new nickname; empty or whitespace-only clears it. */
  nickname: z
    .string()
    .max(STAFF_NICKNAME_MAX * 4, "That nickname is too long")
    .optional()
    .default(""),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // A public label of authority, metered like the grant write it sits beside.
  const limited = await enforceLimit(db, "platformGrant", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;

  const { username, nickname } = parsed.data;
  try {
    const outcome = await setStaffNickname(db, {
      actorId: user.id,
      targetUsername: username ?? null,
      nickname,
    });
    if (!outcome.ok) return failure(outcome.reason, username ?? "");

    if (outcome.changed) {
      logger.info(
        `staff nickname set: @${outcome.username} → ${outcome.nickname ? `"${outcome.nickname}"` : "cleared"}`,
        { code: "staff_nickname", actor: user.id, target: outcome.username }
      );
    }
    return NextResponse.json({
      ok: true,
      changed: outcome.changed,
      target: { username: outcome.username, nickname: outcome.nickname },
    });
  } catch (err) {
    // A unique-index race (two owners, same nickname, same instant) surfaces
    // here as a 23505 from the database the pre-check could not see coming.
    if (/users_staff_nickname_lower_idx|23505/i.test(String((err as Error)?.cause ?? err))) {
      return NextResponse.json(
        { error: "That nickname is already in use.", code: "NICKNAME_TAKEN" },
        { status: 409 }
      );
    }
    throw err;
  }
}

/**
 * Every refusal in one place, with the sentence the operator needs to read —
 * the same convention as the roles route next door.
 */
function failure(reason: NicknameFailure, username: string) {
  switch (reason) {
    case "unknown-target":
      return notFound(`@${username.replace(/^@+/, "")}`);
    case "forbidden":
      return NextResponse.json(
        {
          error: "Only the owner can set someone else's nickname — you can set your own.",
          code: "NICKNAME_FORBIDDEN",
        },
        { status: 403 }
      );
    case "not-staff":
      return badRequest("Nicknames are a staff thing — grant the account a role first.");
    case "too-long":
      return badRequest(`Nicknames cannot be longer than ${STAFF_NICKNAME_MAX} characters.`);
    case "taken":
      return NextResponse.json(
        { error: "That nickname is already in use.", code: "NICKNAME_TAKEN" },
        { status: 409 }
      );
  }
}
