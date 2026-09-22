import { NextRequest, NextResponse } from "next/server";
import { auth, takeChangeEmailSendResult } from "@/lib/auth";
import { db } from "@/lib/db";
import { emailTaken } from "@/lib/queries";
import { changeEmailSchema } from "@/lib/validation";
import { badRequest, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { emailConfigured, sendEmail } from "@/lib/email";
import { emailChangeRequestedEmail } from "@/lib/email-templates";
import { logger } from "@/lib/log";

/**
 * A change request awaits mail delivery TWICE — Better Auth's send callback
 * for the link to the new address, then the tripwire to the old one — and the
 * Gmail SMTP bridge opens a fresh TLS connection per message. On a cold
 * serverless start that can brush Vercel's 10-second default, and a timeout
 * here is the worst kind: the change token may already exist while the user
 * sees a network error, retries, and burns the per-account limit. Same
 * reasoning as the sign-up budget in app/api/auth/[...all]/route.ts.
 */
export const maxDuration = 30;

/**
 * POST /api/me/email — start changing the signed-in user's login email.
 *
 * The login email is a credential, not a profile field: whoever holds it
 * receives the password resets, so moving it must prove two things — that the
 * requester knows the account's password (this route), and that the new
 * address belongs to them (the mailed link, redeemed on /verify-email).
 * Nothing moves until the new inbox proves itself; until then the old address
 * keeps signing in and keeps receiving resets.
 *
 * Why a wrapper instead of Better Auth's endpoint directly:
 *   • `POST /api/auth/change-email` asks for nothing but a session. It is
 *     refused over HTTP (see app/api/auth/[...all]/route.ts) because a stolen
 *     cookie must not be enough to steal the login. This route re-verifies the
 *     current password against the stored hash first.
 *   • Token generation, expiry and redemption stay Better Auth's — there is no
 *     second implementation of \"is this change link still valid\" for the two
 *     to disagree about.
 *   • The old address gets a tripwire notice the moment a change starts, while
 *     the move is still only a link in someone else's inbox.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // Each attempt re-verifies the current password, so this is a password oracle
  // for anyone holding a stolen session cookie — throttled per account, and
  // fail-closed like every other credential endpoint.
  const limited = await enforceLimit(db, "emailChange", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, changeEmailSchema);
  if (!parsed.ok) return parsed.response;
  const { newEmail, currentPassword } = parsed.data;

  if (newEmail === user.email.trim().toLowerCase()) {
    return badRequest("This is already your login email.");
  }

  // Saying \"taken\" to a signed-in user leaks nothing new: the availability
  // endpoint answers the same question, and a silent success here would strand
  // the user waiting for a link to an inbox that will never get one.
  if (await emailTaken(db, newEmail, user.id)) {
    return NextResponse.json(
      { error: "That email is already in use by another account." },
      { status: 409 }
    );
  }

  if (!emailConfigured()) {
    return NextResponse.json(
      {
        error:
          "This deployment has no email provider configured, so the verification link cannot be sent.",
      },
      { status: 503 }
    );
  }

  try {
    const res = await auth.api.verifyPassword({
      headers: req.headers,
      body: { password: currentPassword },
    });
    if (!res.status) return badRequest("Your current password is incorrect.");
  } catch (err) {
    return mapVerifyError(err);
  }

  try {
    await auth.api.changeEmail({
      headers: req.headers,
      body: { newEmail, callbackURL: "/" },
    });
  } catch (err) {
    return mapChangeEmailError(err);
  }

  // Better Auth answers success even when its mail callback failed (the
  // background-task wrapper swallows delivery errors), so the callback stamps
  // its own outcome and this route refuses to claim a mail was sent without
  // seeing a stamped `ok: true`. A MISSING stamp is a different case: the
  // endpoint also answers success without mailing when the address was taken
  // between our check and its own lookup — re-check before blaming the mailer.
  const stamp = takeChangeEmailSendResult(user.id);
  if (!stamp) {
    if (await emailTaken(db, newEmail, user.id)) {
      return NextResponse.json(
        { error: "That email is already in use by another account." },
        { status: 409 }
      );
    }
    logger.error("email-change verification was not mailed and the address is still free", undefined, {
      code: "mail_email_change_unstamped",
    });
    return NextResponse.json(
      { error: "The verification email could not be sent. Please try again." },
      { status: 502 }
    );
  }
  if (!stamp.ok) {
    return NextResponse.json(
      {
        error: stamp.retryable
          ? "The verification email could not be sent. Please try again."
          : // Not a transient failure: the provider looked at this deployment's
            // credentials and refused them (e.g. Gmail SMTP 535 "Invalid
            // login"). Retrying will keep failing until an operator fixes the
            // EMAIL_* configuration, so say that instead of sending the user
            // into a retry loop.
            "The mail service is rejecting this server's sending credentials, so the verification email was not sent. This is a server configuration problem — retrying will not help.",
      },
      { status: 502 }
    );
  }

  // Tripwire to the old address. Best-effort: the request itself succeeded (the
  // new inbox has its link), and failing here would wrongly suggest it did not.
  // A missed notice is still loud in the operator log, because a silent account
  // move is exactly what this mail exists to prevent.
  const name = user.name ?? user.displayName ?? null;
  const notice = emailChangeRequestedEmail({ newEmail, name });
  const noticeResult = await sendEmail({ to: user.email, ...notice });
  if (!noticeResult.ok) {
    logger.error("email-change tripwire notice could not be delivered", undefined, {
      code: "mail_email_change_notice_undeliverable",
      provider: noticeResult.provider ?? "none",
    });
  }

  return NextResponse.json({
    ok: true,
    message: `A verification link is on its way to ${newEmail}. Your login stays ${user.email} until you open it.`,
  });
}

function mapVerifyError(err: unknown): NextResponse {
  const e = err as { body?: { message?: string; code?: string }; message?: string };
  const message = e?.body?.message || e?.message || "";
  const lower = message.toLowerCase();
  if (lower.includes("invalid password") || lower.includes("incorrect")) {
    return badRequest("Your current password is incorrect.");
  }
  if (lower.includes("no password") || lower.includes("credential account")) {
    return badRequest("This account has no password; re-authentication unavailable.");
  }
  return badRequest(message || "Could not verify your password.");
}

function mapChangeEmailError(err: unknown): NextResponse {
  const e = err as {
    message?: string;
    status?: number;
    body?: { message?: string; code?: string };
  };
  const message = e?.body?.message || e?.message || "Could not start the email change.";
  const code = (e?.body?.code || "").toUpperCase();
  const lower = message.toLowerCase();

  if (lower.includes("same") && lower.includes("email")) {
    return badRequest("This is already your login email.");
  }
  if (
    code === "SESSION_NOT_FRESH" ||
    code === "SESSION_EXPIRED" ||
    e?.status === 401 ||
    lower.includes("not fresh") ||
    lower.includes("session expired")
  ) {
    return NextResponse.json(
      { error: "Your session is too old for this. Please sign in again, then retry." },
      { status: 401 }
    );
  }
  if (lower.includes("verification email") && lower.includes("enabled")) {
    return NextResponse.json(
      { error: "Email verification is not available on this deployment." },
      { status: 503 }
    );
  }
  return badRequest(message.slice(0, 240) || "Could not start the email change.");
}
