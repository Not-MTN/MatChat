import { NextResponse } from "next/server";
import type { Db } from "@/lib/db";
import {
  LIMITS,
  clientIp,
  consume,
  limiterUnavailable,
  tooManyRequests,
} from "@/lib/rate-limit";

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
function accountKey(email: string): string {
  return `account:${email.trim().toLowerCase()}`;
}

/** True when this request is Better Auth's password sign-in/up endpoint. */
export function isCredentialEndpoint(req: Request): boolean {
  const path = new URL(req.url).pathname;
  return path.endsWith("/sign-in/email") || path.endsWith("/sign-up/email");
}

function isSignUp(req: Request): boolean {
  return new URL(req.url).pathname.endsWith("/sign-up/email");
}

async function readEmail(req: Request): Promise<string | null> {
  try {
    // Inspect a clone so the original body stays intact for Better Auth.
    const clone = req.clone();
    const body = (await clone.json()) as { email?: unknown };
    if (typeof body?.email === "string") return body.email.trim();
    return null;
  } catch {
    return null; // Not JSON / unreadable — let Better Auth handle it.
  }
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
  if (!isCredentialEndpoint(req)) return null;

  const handle = db ?? (await import("@/lib/db")).db;

  if (isSignUp(req)) {
    const ip = clientIp(req) ?? "unknown";
    const result = await consume(handle, "signUp", `ip:${ip}`);
    return decide(result);
  }

  const email = await readEmail(req);
  if (!email) return null; // Can't identify the account — don't block the request.
  const result = await consume(handle, "signIn", accountKey(email));
  return decide(result);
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
}): NextResponse | null {
  if (result.unavailable) return limiterUnavailable();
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
    console.error("[auth] could not record login event:", err);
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
