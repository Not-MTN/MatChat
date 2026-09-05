import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { rateLimits } from "@/db/schema";

/**
 * Shared, deployment-wide rate limiting.
 *
 * WHY THIS EXISTS
 * The original limiter (lib/auth-rate-limit.ts) stored its sliding window in a
 * per-process `Map`. That is correct for one long-lived server and useless for
 * the deployment this app actually targets: on serverless every concurrent
 * instance holds its own counter, so the effective limit is N× the configured
 * one, and a recycled instance forgets everything. An attacker gets a free
 * reset just by retrying.
 *
 * WHERE THE STATE LIVES
 * In Postgres — the database the app already has. No Redis, no Upstash, no new
 * credentials to invent or provision. The cost is one small upsert per limited
 * request, which is acceptable for the endpoints listed in LIMITS (all of them
 * already do more DB work than that).
 *
 * WHY A FIXED WINDOW, NOT A SLIDING ONE
 * A sliding window needs the list of hit timestamps, so it is read-modify-write
 * — and the Neon HTTP driver has no multi-statement transactions, so two
 * concurrent requests would both read the same list and both write, losing a
 * hit. A fixed window is a single atomic `INSERT ... ON CONFLICT DO UPDATE ...
 * RETURNING`, which is race-free by construction. The trade-off (up to 2× the
 * limit across a window boundary) is irrelevant at these thresholds.
 *
 * FAIL-OPEN
 * If the counter query itself fails, the request is allowed. A database hiccup
 * must not lock every user out of signing in; the endpoints behind this are
 * still authenticated and authorized on their own.
 */

/** One rate-limit rule. */
export interface LimitRule {
  /** Window length in seconds. */
  windowSeconds: number;
  /** Maximum requests permitted per key within one window. */
  max: number;
}

/**
 * Every limited operation, in one table so the policy is reviewable at a glance.
 *
 * Keying choice per rule is deliberate:
 *   • Credential endpoints key on the ACCOUNT under attack, not the IP. The
 *     preview/demo deployment puts every user behind one shared proxy address,
 *     so IP keying would lock everyone out together, while account keying
 *     throttles a password-spray regardless of how many IPs it rotates through.
 *   • Registration keys on IP, because there is no account yet.
 *   • Authenticated actions key on the user id, which is server-derived and
 *     cannot be spoofed.
 */
export const LIMITS = {
  /** Password sign-in attempts against one account. */
  signIn: { windowSeconds: 10 * 60, max: 8 },
  /** New accounts from one IP. Generous: a shared office/school NAT is normal. */
  signUp: { windowSeconds: 60 * 60, max: 20 },
  /** Password changes for one account. */
  passwordChange: { windowSeconds: 60 * 60, max: 10 },
  /** Security operations: session revocation, two-step enable/disable/verify. */
  securityOp: { windowSeconds: 10 * 60, max: 30 },
  /** Account deletion attempts (each one re-checks a password). */
  accountDelete: { windowSeconds: 60 * 60, max: 5 },
  /** Messages sent by one user. Well above human typing speed, below scripting. */
  messageSend: { windowSeconds: 60, max: 60 },
  /** User-directory searches by one user — the main enumeration vector. */
  userSearch: { windowSeconds: 60, max: 60 },
  /** File uploads by one user. */
  upload: { windowSeconds: 60 * 10, max: 60 },
} as const satisfies Record<string, LimitRule>;

export type LimitName = keyof typeof LIMITS;

export interface LimitResult {
  allowed: boolean;
  /** Seconds until the window rolls over. 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * Count one hit against `name:subject` and report whether it may proceed.
 *
 * The whole decision is one statement:
 *   • no row, or the stored window has expired → start a new window at 1 hit
 *   • otherwise → increment
 * and the returned row tells us the post-increment state. Because the reset is
 * part of the same UPDATE, expiry needs no separate sweep.
 */
export async function consume(
  db: Db,
  name: LimitName,
  subject: string,
  now: number = Date.now()
): Promise<LimitResult> {
  const rule = LIMITS[name];
  const windowMs = rule.windowSeconds * 1000;
  const key = `${name}:${subject}`;

  try {
    const rows = (await db.execute(sql`
      INSERT INTO ${rateLimits} ("key", "window_start", "hits", "updated_at")
      VALUES (${key}, ${now}, 1, now())
      ON CONFLICT ("key") DO UPDATE SET
        "window_start" = CASE
          WHEN ${rateLimits.windowStart} + ${windowMs} <= ${now} THEN ${now}
          ELSE ${rateLimits.windowStart}
        END,
        "hits" = CASE
          WHEN ${rateLimits.windowStart} + ${windowMs} <= ${now} THEN 1
          ELSE ${rateLimits.hits} + 1
        END,
        "updated_at" = now()
      RETURNING "hits", "window_start"
    `)) as unknown as { rows?: Array<{ hits: number; window_start: string | number }> } | Array<{
      hits: number;
      window_start: string | number;
    }>;

    // drizzle returns {rows} on some drivers and a bare array on others.
    const row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
    if (!row) return { allowed: true, retryAfterSeconds: 0 };

    const hits = Number(row.hits);
    const windowStart = Number(row.window_start);
    if (hits <= rule.max) return { allowed: true, retryAfterSeconds: 0 };

    const retryAfterMs = windowStart + windowMs - now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  } catch (err) {
    // Fail open — see the note at the top of this file.
    console.error("[rate-limit] counter unavailable, allowing request:", err);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** The standard 429 body/headers used by every limited endpoint. */
export function tooManyRequests(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    {
      error: "Too many requests. Please wait a moment and try again.",
      code: "RATE_LIMIT_EXCEEDED",
    },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
  );
}

/**
 * Convenience wrapper: returns a ready 429 response when the caller is over the
 * limit, or null when the request should proceed.
 */
export async function enforceLimit(
  db: Db,
  name: LimitName,
  subject: string
): Promise<NextResponse | null> {
  const result = await consume(db, name, subject);
  return result.allowed ? null : tooManyRequests(result.retryAfterSeconds);
}

/** The client IP as seen through the proxy, or null when it cannot be determined. */
export function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || null;
  return req.headers.get("x-real-ip");
}

/** Test hook: clear every counter. */
export async function resetAllLimits(db: Db): Promise<void> {
  await db.delete(rateLimits);
}
