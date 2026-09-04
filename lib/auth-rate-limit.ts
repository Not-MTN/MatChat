import { NextResponse } from "next/server";

/**
 * Brute-force / abuse protection for the credential endpoints that Better Auth
 * handles internally (`/api/auth/sign-in/email`, `/api/auth/sign-up/email`).
 *
 * Why not Better Auth's built-in rate limiter? It keys purely by client IP +
 * path (with an aggressive 3-per-10s default for sign-in/up). That is a poor fit
 * here: the whole demo/preview rides one shared proxy address, so an IP-keyed
 * bucket would lock every user out together after a handful of logins. Keying by
 * the *account being attacked* is the meaningful brute-force defense (an
 * attacker iterating passwords for one target address is throttled regardless of
 * which IP they rotate) and it cannot accidentally lock unrelated users out.
 *
 * Storage is an in-process sliding window. That is correct for the single-server
 * dev/demo deployment and the local `npm run dev` server. It is NOT shared across
 * serverless instances — for a scaled Vercel/FaaS deployment swap the Map for a
 * shared counter (Redis/Upstash or the Neon DB). See the note in README/docs if
 * that ever happens.
 */

/** Allowed credential attempts for one account within the window. */
const SIGN_IN_WINDOW_SECONDS = 10 * 60;
const SIGN_IN_MAX_PER_ACCOUNT = 8;

/** Anti-spam ceiling for new-account signups from one IP. Generous on purpose so
 *  a room sharing an IP can still register; real spam is far higher than this. */
const SIGN_UP_WINDOW_SECONDS = 60 * 60;
const SIGN_UP_MAX_PER_IP = 20;

/** Size guard so a misbehaving key space can't grow without bound. */
const MAX_BUCKETS = 20_000;

type Bucket = { hits: number[] }; // ascending hit timestamps (ms)

const store = new Map<string, Bucket>();

/** Normalize an account key (case-insensitive email, trimmed). */
function accountKey(email: string): string {
  return `account:${email.trim().toLowerCase()}`;
}

/**
 * Records one hit against `key` and reports whether it may proceed. A sliding
 * window: a hit is allowed if fewer than `max` other hits occurred in the last
 * `windowSeconds`. Returns seconds until a retry is possible when blocked.
 */
export function hit(
  key: string,
  windowSeconds: number,
  max: number,
  now = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const windowMs = windowSeconds * 1000;
  let bucket = store.get(key);

  if (!bucket) {
    bucket = { hits: [] };
    store.set(key, bucket);
    // Opportunistic cleanup when the store is large.
    if (store.size > MAX_BUCKETS) pruneStale(windowMs, now);
  }

  const cutoff = now - windowMs;
  bucket.hits = bucket.hits.filter((t) => t > cutoff);

  if (bucket.hits.length >= max) {
    const retryAfterMs = (bucket.hits[0] ?? now) + windowMs - now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  }

  bucket.hits.push(now);
  bucket.hits.sort((a, b) => a - b);
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Removes buckets whose newest hit has aged out. Only called on pressure. */
function pruneStale(windowMs: number, now: number) {
  for (const [key, bucket] of store) {
    const newest = bucket.hits[bucket.hits.length - 1];
    if (newest === undefined || now - newest > windowMs) store.delete(key);
  }
}

/** Test hook: forget everything (used by the verify harness). */
export function resetRateLimits(): void {
  store.clear();
}

function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || null;
  return req.headers.get("x-real-ip");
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

function tooMany(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    {
      message:
        "Too many attempts. Please wait a moment and try again.",
      code: "RATE_LIMIT_EXCEEDED",
      status: 429,
    },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds) },
    }
  );
}

/**
 * Enforces the sign-in/up limits. Returns a 429 response when the caller has
 * exceeded the limit, otherwise null (the request should proceed to Better Auth).
 *
 * Used by app/api/auth/[...all]/route.ts — the single choke point through which
 * every password sign-in/sign-up flows.
 */
export async function enforceAuthRateLimit(
  req: Request
): Promise<NextResponse | null> {
  if (!isCredentialEndpoint(req)) return null;

  if (isSignUp(req)) {
    const ip = clientIp(req) ?? "unknown";
    const result = hit(`signup:${ip}`, SIGN_UP_WINDOW_SECONDS, SIGN_UP_MAX_PER_IP);
    return result.allowed ? null : tooMany(result.retryAfterSeconds);
  }

  const email = await readEmail(req);
  if (!email) return null; // Can't identify the account — don't block the request.
  const result = hit(accountKey(email), SIGN_IN_WINDOW_SECONDS, SIGN_IN_MAX_PER_ACCOUNT);
  return result.allowed ? null : tooMany(result.retryAfterSeconds);
}

/** Exported for tests / diagnostics. */
export const __rateLimitConfig = {
  SIGN_IN_WINDOW_SECONDS,
  SIGN_IN_MAX_PER_ACCOUNT,
  SIGN_UP_WINDOW_SECONDS,
  SIGN_UP_MAX_PER_IP,
};
