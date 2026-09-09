import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { users } from "@/db/schema";
import { db } from "@/lib/db";
import { auth, takeResetSendResult } from "@/lib/auth";
import { enforceAuthRateLimit } from "@/lib/auth-rate-limit";
import { enterRequestScope, logger } from "@/lib/log";
import { readBody } from "@/lib/api";

/**
 * POST /api/auth/request-password-reset — the forgot-password submit.
 *
 * ── WHY THIS ROUTE EXISTS ───────────────────────────────────────────────────
 * Better Auth's own handler answers every request the same way — HTTP 200 with
 * "If this email exists in our system, check your email for the reset link" —
 * whether it sent mail, could not send mail, or found no account at all. The
 * uniform answer is deliberate (no account enumeration), but it means the form
 * *always claims success*: an address that was never registered, a mail
 * provider that is down, and a delivery that actually happened are
 * indistinguishable to the person who just submitted the form. In practice
 * that turned "we could not send it" into a silent dead end — the exact bug
 * that strands someone whose login email changed but whose account still uses
 * the old one.
 *
 * This static route shadows Better Auth's handler for this path (Next resolves
 * a concrete segment before the catch-all in app/api/auth/[...all]), and it
 * answers truthfully:
 *
 *   • account found + mail handed to the provider  → 200 "a link is on its way"
 *   • no account with that address                 → 503, "nothing was sent"
 *   • account found but the mail could not be sent → 503, "nothing was sent"
 *
 * The two failure bodies are THE SAME RESPONSE, byte for byte (same status,
 * same text, same code) — this is a deliberate product decision, recorded in
 * scripts/verify-auth.ts: the endpoint keeps refusing to tell a caller which
 * of the two it was. It now simply refuses to *lie about having sent mail*.
 * (A success necessarily reveals that the address is registered — that is the
 * price of giving real users an error instead of a fake receipt, and the rate
 * limits below are consumed identically for every request so the limiter
 * itself never becomes a sharper oracle than the response.)
 *
 * The token is still minted, stored and redeemed by Better Auth — this route
 * delegates to `auth.api.requestPasswordReset` for a found account, and
 * lib/auth.ts's `sendResetPassword` stamps its real delivery outcome (Better
 * Auth's own handler would answer 200 even when no mail left the building),
 * which turns a mail outage into the 503 above instead of a swallowed log
 * line.
 *
 * ── RATE LIMITS ─────────────────────────────────────────────────────────────
 * The catch-all used to meter this path (lib/auth-rate-limit.ts); this route
 * shadows it, so it calls the same enforcement itself. Both buckets
 * (per-address and per-IP) are consumed BEFORE the account lookup, for every
 * request — the counters must never behave differently for registered and
 * unregistered addresses.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = {
  "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
  pragma: "no-cache",
};

/** Stamp an auth-adjacent response uncacheable (see the catch-all's rationale). */
function uncacheable(res: NextResponse): NextResponse {
  res.headers.set("cache-control", NO_STORE["cache-control"]);
  res.headers.set("pragma", NO_STORE.pragma);
  return res;
}

const RESET_REQUEST_BODY = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Enter a valid email address")
    .max(254, "That email address is too long"),
  // Where Better Auth should send the user after the reset. Relative-only on
  // purpose: the token that changes a password must never travel in a link to
  // a caller-chosen host.
  redirectTo: z.string().trim().min(1).optional(),
});

/**
 * The one failure body for every "no reset email was sent" cause.
 *
 * Byte-for-byte identical (status, text, code) whether the address has no
 * account or the mail service refused the message, so the endpoint never
 * tells a caller which of the two it was. The wording is chosen to be useful
 * in both cases: a typo or a stale address is the overwhelmingly common one,
 * and the sentence applies equally when the mail service is the problem.
 */
const NOT_SENT_STATUS = 503;
const NOT_SENT_CODE = "RESET_EMAIL_NOT_SENT";
const NOT_SENT_ERROR =
  "We could not send a reset email to that address, so nothing was sent. Reset links can only go to the email address stored on the account — check the address for typos, then try again in a few minutes.";

function notSent(): NextResponse {
  return NextResponse.json(
    { error: NOT_SENT_ERROR, code: NOT_SENT_CODE },
    { status: NOT_SENT_STATUS, headers: NO_STORE }
  );
}

function sent(): NextResponse {
  return NextResponse.json(
    {
      status: true,
      message:
        "A password reset link is on its way to the email address on your account. It expires in 15 minutes and can be used once.",
    },
    { headers: NO_STORE }
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  enterRequestScope(req);
  try {
    // Same buckets, same ordering, same fail-closed semantics as when this
    // path ran through the catch-all. Consumed before anything else — see the
    // header comment for why the lookup must not come first.
    const limited = await enforceAuthRateLimit(req);
    if (limited) return uncacheable(limited);

    // Through the shared capped reader (1 MB, 413 above it) and the uniform
    // zod funnel — the repo-wide rule is that no route parses a JSON body by
    // hand (see scripts/verify.ts's source scan).
    const parsed = await readBody(req, RESET_REQUEST_BODY);
    if (!parsed.ok) return uncacheable(parsed.response);
    const { email, redirectTo } = parsed.data;
    if (redirectTo && !redirectTo.startsWith("/")) {
      return uncacheable(NextResponse.json({ error: "redirectTo must be a same-site path" }, { status: 400, headers: NO_STORE }));
    }

    // The address on file is the only address a reset may go to. Better Auth
    // lowercases on write, so compare case-insensitively to find it.
    const [row] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email})`)
      .limit(1);

    if (!row) {
      logger.info("password reset requested for an unregistered address — nothing was sent", {
        code: "reset_request_no_account",
      });
      return uncacheable(notSent());
    }

    // Found: hand everything to Better Auth so the token lifecycle (mint,
    // store, expire, single-use redemption) stays in the one implementation.
    // Better Auth's own handler would answer 200 even if the mail could not
    // be sent, so the delivery truth rides in lib/auth.ts's
    // `resetSendResults`: the callback stamps its outcome while the endpoint
    // awaits it, and only a stamped `ok: true` becomes the success response.
    // Anything else (callback failure, endpoint error, a future Better Auth
    // that no longer awaits) is "nothing was sent" — the same honest error an
    // unknown address gets.
    let delivered: unknown;
    try {
      delivered = await auth.api.requestPasswordReset({
        body: { email: row.email, redirectTo: redirectTo ?? "/reset-password" },
        headers: req.headers,
      });
    } catch (err) {
      logger.error("password-reset endpoint failed after the account was found", err, {
        code: "reset_endpoint_failed",
      });
      return uncacheable(notSent());
    }
    const outcome = takeResetSendResult(row.id);
    if (!delivered || (delivered as { status?: unknown })?.status !== true || !outcome?.ok) {
      logger.error("password-reset endpoint did not confirm the mail was sent", undefined, {
        code: "reset_delivery_unconfirmed",
        provider: outcome?.provider ?? null,
      });
      return uncacheable(notSent());
    }

    return uncacheable(sent());
  } catch (err) {
    logger.error("auth POST failed, answering 500", err, { code: "auth_post_failed" });
    return NextResponse.json(
      {
        error: "Authentication service temporarily unavailable. Please try again.",
        code: "AUTH_ERROR",
      },
      { status: 500, headers: NO_STORE }
    );
  }
}
