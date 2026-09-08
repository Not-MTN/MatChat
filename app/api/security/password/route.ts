import { logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { badRequest, gateTwoStep, readBody, requireSession, unauthorized } from "@/lib/api";
import { db } from "@/lib/db";
import { changePasswordSchema } from "@/lib/validation";
import { enforceLimit } from "@/lib/rate-limit";
import { revokeOtherSessions } from "@/lib/queries";

/**
 * POST /api/security/password — change the signed-in user's password.
 *
 * Requires the current password to be correct. Delegates to Better Auth's
 * changePassword endpoint (which re-validates the session against the database,
 * bypassing the signed cookie cache) so hashing and account updates stay on
 * battle-tested code. The current session stays signed in.
 */
export async function POST(req: NextRequest) {
  // The current session token is needed to spare this device when we revoke
  // the others below.
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // Each attempt verifies the current password, so this is a password oracle
  // for anyone holding a stolen session cookie. Throttled per account.
  const limited = await enforceLimit(db, "passwordChange", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, changePasswordSchema);
  if (!parsed.ok) return parsed.response;
  const { currentPassword, newPassword } = parsed.data;

  try {
    await auth.api.changePassword({
      headers: req.headers,
      body: { currentPassword, newPassword },
    });
  } catch (err) {
    return mapChangePasswordError(err);
  }

  // Changing a password is the standard reaction to "someone else is in my
  // account". If the other sessions survive it, the thief keeps their access
  // and the user believes they have fixed the problem — so revoke every OTHER
  // session, keeping the device that made the change signed in.
  //
  // Best-effort: the password is already changed at this point, and reporting
  // a failure would wrongly suggest it was not.
  let revokedSessions = 0;
  try {
    revokedSessions = await revokeOtherSessions(db, user.id, token);
  } catch (err) {
    logger.error("password change could not revoke other sessions", err, { code: "session_revocation_failed" });
  }

  return NextResponse.json({ ok: true, revokedSessions });
}

function mapChangePasswordError(err: unknown): NextResponse {
  const e = err as {
    message?: string;
    body?: { message?: string; code?: string };
  };
  const message = e?.body?.message || e?.message || "Could not change your password";
  const lower = message.toLowerCase();

  if (lower.includes("invalid password") || lower.includes("incorrect")) {
    return badRequest("Your current password is incorrect.");
  }
  if (lower.includes("too short")) {
    return badRequest("Your new password is too short.");
  }
  if (lower.includes("too long")) {
    return badRequest("Your new password is too long.");
  }
  if (lower.includes("credential account") || lower.includes("no password")) {
    return badRequest("This account has no password set to change.");
  }
  return badRequest(message);
}
