import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/db/schema";
import { notFound, requireUnlockedUser } from "@/lib/api";
import { auth, takeVerificationSendResult } from "@/lib/auth";
import { emailConfigured } from "@/lib/email";
import { consume } from "@/lib/rate-limit";
import { accountKey } from "@/lib/auth-rate-limit";

/**
 * /api/me/email-verification — the "confirm your address" affordance.
 *
 * ── WHY THIS ROUTE EXISTS ───────────────────────────────────────────────────
 * Better Auth owns verification state, and its `/send-verification-email`
 * endpoint is reachable from the client. Two things make it wrong as the only
 * path here:
 *
 *   1. **The banner needs to know the current state.** `/api/me` deliberately
 *      does not carry a "verified" flag (it is a profile payload, not a security
 *      payload), so the UI would have to infer verification from a missing
 *      field. This route answers the one question — verified or not — directly.
 *   2. **A resend must be rate limited and must not let the caller choose the
 *      address.** Better Auth's endpoint takes `email` in the body and checks it
 *      against the session, which is correct but unthrottled for this deployment
 *      (its own rate limiter is off, see lib/auth.ts). The throttle belongs on
 *      the route that a user can press a button on repeatedly.
 *
 * ── THE RESERVE CASE ────────────────────────────────────────────────────────
 * POST does not send mail itself: it calls `auth.api.sendVerificationEmail`, so
 * token generation, expiry, and the "already verified" answer all stay in one
 * implementation. The address is read from the DATABASE for the session's own
 * user and passed in solely because the endpoint requires it — a
 * client-supplied address would let someone point a verification mail (and its
 * token) at a third party, which is exactly the confusion this avoids.
 *
 * When email delivery is not configured at all (a fresh clone, the demo
 * deployment) the route says so instead of replying "sent" to a message nobody
 * will ever receive.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * The resend awaits Better Auth's send callback, which awaits the provider —
 * one message, but the Gmail SMTP bridge opens a fresh TLS connection per
 * send, and a cold start can brush Vercel's 10-second default. Same reasoning
 * as the change route (app/api/me/email) and sign-up (app/api/auth/[...all]).
 */
export const maxDuration = 30;

async function sessionUser(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  return gate.user;
}

export async function GET(req: NextRequest) {
  const user = await sessionUser(req);
  if (user instanceof NextResponse) return user;

  const [row] = await db
    .select({ email: users.email, verified: users.emailVerified })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (!row) return notFound("User");

  return NextResponse.json(
    {
      email: row.email ?? null,
      verified: !!row.verified,
      // Distinguishes "nothing to do" from "we cannot do it for you", so the UI
      // never promises an email that will never arrive.
      canResend: !row.verified && emailConfigured(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const user = await sessionUser(req);
  if (user instanceof NextResponse) return user;

  if (!emailConfigured()) {
    return NextResponse.json(
      { error: "This deployment has no email provider configured, so the link cannot be sent." },
      { status: 503 }
    );
  }

  const [row] = await db
    .select({ email: users.email, verified: users.emailVerified })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (!row) return notFound("User");
  if (!row.email) {
    return NextResponse.json({ error: "This account has no email address on file." }, { status: 400 });
  }
  if (row.verified) {
    return NextResponse.json({ ok: true, alreadyVerified: true, message: "That address is already verified." });
  }

  const limit = await consume(db, "verificationEmail", accountKey(row.email));
  if (!limit.allowed) {
    return NextResponse.json(
      { error: `Too many verification emails. Try again in ${Math.ceil(limit.retryAfterSeconds ?? 60)}s.` },
      {
        status: 429,
        headers: { "Retry-After": String(Math.ceil(limit.retryAfterSeconds ?? 60)) },
      }
    );
  }
  // A failed limit lookup must not become a way to mail someone unlimited
  // tokens. `consume` already fails closed for security limits — this name is in
  // that set; the check is here so the next person to edit the list sees it.
  if (limit.unavailable) {
    return NextResponse.json(
      { error: "Rate limiting is unavailable right now; please try again shortly." },
      { status: 503 }
    );
  }

  // Better Auth validates the address against the session and rejects a mismatch
  // (EMAIL_MISMATCH), so this call cannot be redirected at another account.
  let result: unknown;
  try {
    result = await auth.api.sendVerificationEmail({
      body: { email: row.email, callbackURL: "/" },
      headers: req.headers,
    });
  } catch {
    // No token or provider detail is returned to the browser; the server log
    // from lib/email.ts has the operator-facing diagnosis.
    takeVerificationSendResult(user.id);
    return NextResponse.json({ error: "The verification email could not be sent. Please try again shortly." }, { status: 502 });
  }

  const delivery = takeVerificationSendResult(user.id);
  if ((result as { status?: boolean } | null)?.status !== true || !delivery?.ok) {
    return NextResponse.json(
      { error: "The verification email could not be sent. Please try again shortly." },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true, message: "Verification email sent." });
}
