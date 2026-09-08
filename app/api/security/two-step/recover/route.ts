import { NextRequest, NextResponse } from "next/server";
import { describeError, logger } from "@/lib/log";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { recordLoginEvent, revokeOtherSessions, setTwoStepHash } from "@/lib/queries";
import { redeemRecoveryCode } from "@/lib/recovery-codes";
import { twoStepRecoverSchema } from "@/lib/validation";
import { badRequest, readBody, requireSession, unauthorized } from "@/lib/api";
import {
  TWO_STEP_COOKIE,
  hashTwoStepPassword,
  signTwoStepCookie,
  unlockCookieAttributes,
} from "@/lib/two-step";

/**
 * POST /api/security/two-step/recover — spend one recovery code to set a new
 * two-step passcode.
 *
 * DELIBERATELY NOT BEHIND `gateTwoStep`: this is the route for someone standing
 * outside that gate, and gating it would make the codes decorative. What stands in
 * its place is the thing the gate protects — knowledge of a 73-bit secret the server
 * minted and only the account owner was ever shown — plus five attempts per ten
 * minutes, and these four properties:
 *
 *   • every refusal is the SAME sentence, so a leaked code list cannot be triaged
 *     for which entries still work;
 *   • the code is consumed before the new passcode is written, so a failure partway
 *     through cannot leave a spent code *and* the old passcode in place;
 *   • a successful reset revokes every other session and lands in the login history
 *     as method `recovery-code`, because "someone reset my second factor with a code
 *     they found" is exactly what that ledger exists to show;
 *   • the current session is granted the unlock, so the person who just proved a
 *     code is not locked out by the thing they changed.
 *
 * The new passcode is hashed with the same scrypt parameters as `two-step` itself —
 * one definition of "how a passcode is stored", so the two can never drift into a
 * state where a code is verified against a weaker hash than the login form is.
 */
export async function POST(req: NextRequest) {
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();

  // Metered before the body is parsed: the limit exists to bound how many codes
  // can be *tried*, and a malformed payload is still a try.
  const limited = await enforceLimit(db, "twoStepRecover", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, twoStepRecoverSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await redeemRecoveryCode(db, parsed.data.code);
  // `outcome.userId !== user.id` is the important half of this condition. Codes
  // are looked up by hash with no user id in the query (that is what makes
  // redemption one indexed read), so a code belonging to someone else WILL match
  // here — and without the ownership check, pasting a code you found would reset
  // the passcode of the stranger who owns it. The refusal is the same generic
  // sentence either way: "not your code" and "not a code" must be
  // indistinguishable, or the endpoint becomes a way to test ownership.
  if (!outcome.ok || outcome.userId !== user.id) {
    return badRequest("That recovery code was not accepted.");
  }

  await setTwoStepHash(db, user.id, hashTwoStepPassword(parsed.data.password));

  const res = NextResponse.json({
    ok: true,
    enabled: true,
    // The only fact returned besides success. An owner who sees "9 of 10 used"
    // with no memory of spending eight codes has their answer, and that answer
    // costs an attacker nothing to receive.
    remaining: outcome.remaining,
  });

  try {
    const revoked = await revokeOtherSessions(db, user.id, token);
    res.headers.set("x-matchat-revoked-sessions", String(revoked));
  } catch (err) {
    // The reset has already happened; an error here would suggest it failed,
    // which is a worse outcome than a logged one.
    logger.error("recovery reset could not revoke other sessions", err, {
      code: "session_revocation_failed",
    });
  }

  if (token) {
    res.cookies.set(TWO_STEP_COOKIE, signTwoStepCookie(user.id, token), unlockCookieAttributes());
  }

  try {
    await recordLoginEvent(
      db,
      user.id,
      "recovery-code",
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
      req.headers.get("user-agent")
    );
  } catch (err) {
    logger.warn("recovery reset could not be written to the login history", {
      code: "login_event_write_failed",
      error: describeError(err),
    });
  }

  return res;
}
