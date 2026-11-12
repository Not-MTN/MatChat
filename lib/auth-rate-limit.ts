import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { Db } from "@/lib/db";
import {
  LIMITS,
  clientIp,
  consume,
  limiterUnavailable,
  tooManyRequests,
  type CounterFailure,
} from "@/lib/rate-limit";
import { logger } from "@/lib/log";

/**
 * Brute-force / abuse protection for the credential endpoints that Better Auth
 * handles internally (`/api/auth/sign-in/email`, `/api/auth/sign-up/email`).
 *
 * This module is now a thin adapter: it decides WHICH bucket a credential
 * request belongs to, while the counting itself lives in lib/rate-limit.ts,
 * backed by a shared Postgres table. The previous in-process Map gave each
 * serverless instance its own private allowance and forgot everything whenever
 * an instance was recycled, so the advertised limit was not the enforced one.
 *
 * Why not Better Auth's built-in rate limiter? It keys purely by client IP +
 * path (with an aggressive 3-per-10s default for sign-in/up). That is a poor fit
 * here: the whole demo/preview rides one shared proxy address, so an IP-keyed
 * bucket would lock every user out together after a handful of logins. Keying by
 * the *account being attacked* is the meaningful brute-force defense (an
 * attacker iterating passwords for one target address is throttled regardless of
 * which IP they rotate) and it cannot accidentally lock unrelated users out.
 */

/** Normalize an account key (case-insensitive email, trimmed). */
export function accountKey(email: string): string {
  return `account:${email.trim().toLowerCase()}`;
}

/** Better Auth paths this module meters, and how. */
type AuthAction =
  | { kind: "sign-in" }
  | { kind: "sign-up" }
  | { kind: "password-reset-request" }
  | { kind: "password-reset-confirm" }
  | { kind: "send-verification" }
  | null;

/**
 * Which recovery/credential action a request is, from its path only.
 *
 * Matching on the trailing path segment (rather than a regex over the whole
 * URL) keeps this honest if Better Auth ever changes its base path, which is
 * the deployment-dependent part we do not control.
 */
export function classifyAuthAction(req: Request): AuthAction {
  const path = new URL(req.url).pathname;
  if (path.endsWith("/sign-in/email")) return { kind: "sign-in" };
  if (path.endsWith("/sign-up/email")) return { kind: "sign-up" };
  if (path.endsWith("/request-password-reset") || path.endsWith("/request-bot-password-reset")) {
    return { kind: "password-reset-request" };
  }
  // `/reset-password/:token` is Better Auth's GET redirect handler; the POST is
  // the one that consumes a token, and that is what needs metering.
  if (path.endsWith("/reset-password") && req.method === "POST") {
    return { kind: "password-reset-confirm" };
  }
  if (path.endsWith("/send-verification-email")) return { kind: "send-verification" };
  return null;
}

/** True when this request is Better Auth's password sign-in/up endpoint. */
export function isCredentialEndpoint(req: Request): boolean {
  const action = classifyAuthAction(req);
  return action?.kind === "sign-in" || action?.kind === "sign-up";
}

function isSignUp(req: Request): boolean {
  return classifyAuthAction(req)?.kind === "sign-up";
}

/** Read a field off a CLONE of the request, leaving the real body intact. */
async function readField(req: Request, field: string): Promise<string | null> {
  try {
    const clone = req.clone();
    const body = (await clone.json()) as Record<string, unknown>;
    const value = body?.[field];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null; // Not JSON / unreadable — let Better Auth handle it.
  }
}

async function readEmail(req: Request): Promise<string | null> {
  return readField(req, "email");
}

/**
 * Identity for a token redemption: the token itself.
 *
 * There is no account to key on (that is the point of a reset link), so the
 * bucket is the credential being spent. It cannot be used to learn anything
 * about who owns the token, and it means one leaked token cannot be brute
 * forced against the endpoint at line rate.
 */
function resetTokenOf(req: Request): Promise<string | null> {
  return readField(req, "token");
}

/**
 * Enforces the sign-in/up limits. Returns a 429 response when the caller has
 * exceeded the limit, otherwise null (the request should proceed to Better Auth).
 *
 * Used by app/api/auth/[...all]/route.ts — the single choke point through which
 * every password sign-in/sign-up flows. `db` is injectable so the verify
 * harness can run the real logic against its own PGlite database.
 */
export async function enforceAuthRateLimit(
  req: Request,
  db?: Db
): Promise<NextResponse | null> {
  const action = classifyAuthAction(req);
  if (!action) return null;

  const handle = db ?? (await import("@/lib/db")).db;
  const ip = clientIp(req) ?? "unknown";

  if (action.kind === "sign-up") {
    const result = await consume(handle, "signUp", `ip:${ip}`);
    return decide(result);
  }

  if (action.kind === "sign-in") {
    // The IP bucket is consumed FIRST and independently of the account bucket,
    // because the attack it exists for is precisely the one where the account
    // buckets never fill (one password, many addresses). It is deliberately
    // loose — see LIMITS.signInIp for the derivation — and it counts attempts
    // whether or not the address exists, so it cannot be used to probe which
    // accounts are real either.
    const perIp = await consume(handle, "signInIp", `ip:${ip}`);
    if (!perIp.allowed) return decide(perIp);

    const email = await readEmail(req);
    if (!email) return null; // Can't identify the account — don't block the request.
    const perAccount = await consume(handle, "signIn", accountKey(email));
    return decide(perAccount);
  }

  if (action.kind === "password-reset-request") {
    const email = await readEmail(req);
    // Both buckets are consumed even when the address is unknown: the whole
    // point of this endpoint is that we do not tell the caller which is which,
    // and that has to stay true of the LIMITS too — an attacker must not be
    // able to learn "this address exists" from one bucket filling faster than
    // the other.
    const perIp = await consume(handle, "passwordResetIp", `ip:${ip}`);
    if (!perIp.allowed) return decide(perIp);
    if (!email) return null;
    const perAccount = await consume(handle, "passwordResetRequest", accountKey(email));
    return decide(perAccount);
  }

  if (action.kind === "password-reset-confirm") {
    const token = await resetTokenOf(req);
    if (!token) return null;
    const result = await consume(handle, "passwordResetConfirm", `token:${hashToken(token)}`);
    return decide(result);
  }

  // send-verification-email: keyed by the address, because that is the inbox
  // being hammered. Same limit for signed-in and anonymous callers.
  const email = await readEmail(req);
  if (!email) return null;
  const result = await consume(handle, "verificationEmail", accountKey(email));
  return decide(result);
}

/**
 * Bucket key for a token: a digest, never the token itself.
 *
 * Rate-limit rows are readable by anything with database access and are written
 * into logs by the health/diagnostic paths, so a raw reset token sitting in
 * `rate_limits.key` would be a second copy of a live credential.
 */
function hashToken(token: string): string {
  return createHash("sha256").update(`matchat/reset-bucket:${token}`).digest("hex").slice(0, 32);
}

/**
 * Turns a counter result into a response. Credential endpoints fail CLOSED: if
 * the counter could not be consulted we refuse rather than hand an attacker an
 * unmetered window of password guesses.
 */
function decide(result: {
  allowed: boolean;
  retryAfterSeconds: number;
  unavailable?: boolean;
  cause?: CounterFailure;
}): NextResponse | null {
  // The cause is passed on deliberately: on a misconfigured deployment this is
  // the difference between the user seeing "temporarily unavailable" for ever
  // and being told the database is not set up (see CounterFailure).
  if (result.unavailable) return limiterUnavailable(result.cause);
  return result.allowed ? null : tooManyRequests(result.retryAfterSeconds);
}

/**
 * Record a successful credential sign-in / registration in the login history.
 *
 * WHY THIS LIVES HERE AND NOT IN THE CLIENT
 * Login history used to be written by the login and register pages POSTing to
 * /api/security/login-events after a successful submit. That records only the
 * logins that a cooperating client chooses to report — precisely the opposite
 * of what a security log is for. Anyone signing in by calling
 * /api/auth/sign-in/email directly (which is exactly what someone using stolen
 * credentials would do) left no trace at all, so "recent logins" could look
 * clean while the account was being used by someone else.
 *
 * Recording it at the auth choke point instead means every successful password
 * sign-in is logged, whatever client produced it. IP and user agent come from
 * the request headers, never from a body field.
 *
 * Best-effort: a logging failure must never turn a successful sign-in into an
 * error, so everything here is swallowed.
 */
export async function recordCredentialLogin(
  req: Request,
  res: Response,
  db?: Db
): Promise<void> {
  try {
    if (!isCredentialEndpoint(req)) return;
    if (!res.ok) return;

    // Read the user id off a CLONE so the real response body stays readable.
    const body = (await res.clone().json()) as { user?: { id?: unknown } };
    const userId = body?.user?.id;
    if (typeof userId !== "string" || !userId) return;

    const handle = db ?? (await import("@/lib/db")).db;
    const { recordLoginEvent } = await import("@/lib/queries");
    await recordLoginEvent(
      handle,
      userId,
      isSignUp(req) ? "register" : "password",
      clientIp(req),
      req.headers.get("user-agent")
    );
  } catch (err) {
    logger.error("could not record the login event", err, { code: "login_event_unrecorded" });
  }
}

/** Test hook: forget every counter (used by the verify harness). */
export async function resetRateLimits(db: Db): Promise<void> {
  const { resetAllLimits } = await import("@/lib/rate-limit");
  await resetAllLimits(db);
}

/** Exported for tests / diagnostics. Mirrors the shared LIMITS table. */
export const __rateLimitConfig = {
  SIGN_IN_WINDOW_SECONDS: LIMITS.signIn.windowSeconds,
  SIGN_IN_MAX_PER_ACCOUNT: LIMITS.signIn.max,
  SIGN_UP_WINDOW_SECONDS: LIMITS.signUp.windowSeconds,
  SIGN_UP_MAX_PER_IP: LIMITS.signUp.max,
};
