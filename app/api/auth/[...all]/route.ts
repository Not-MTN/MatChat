import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { enforceAuthRateLimit, recordCredentialLogin } from "@/lib/auth-rate-limit";
import { toNextJsHandler } from "better-auth/next-js";

// Better Auth handles its own error logging (see `logger` in lib/auth.ts), so
// this stays the canonical handler. The verbose error-serialization wrapper that
// used to live here was diagnostic scaffolding for the registration bug, which
// is now fixed and covered by `npm run verify:auth`.
const { GET: authGet, POST: authPost } = toNextJsHandler(auth);

export async function GET(req: NextRequest): Promise<NextResponse | Response> {
  try {
    return await authGet(req);
  } catch (err) {
    console.error("[auth][GET] unhandled error (returning 500):", err);
    // If the DB is misconfigured this is the signal that would otherwise become
    // an opaque page-level crash on Vercel. Return JSON so the client can show
    // the message instead of "This page couldn't load".
    const message = err instanceof Error ? err.message : "Authentication failed";
    const isMissingDb = /DATABASE_URL/i.test(message) || !process.env.DATABASE_URL;
    return NextResponse.json(
      {
        error: isMissingDb
          ? "Database is not configured. Set DATABASE_URL in Vercel and redeploy."
          : "Authentication service temporarily unavailable. Please try again.",
        code: isMissingDb ? "MISSING_DATABASE_URL" : "AUTH_ERROR",
        details: process.env.NODE_ENV !== "production" ? message.slice(0, 500) : undefined,
      },
      { status: 500 }
    );
  }
}

/**
 * POST — Better Auth's dispatcher for every auth action (sign-in, sign-up,
 * sign-out, session refresh, …).
 *
 * Before delegating to Better Auth we run an account-keyed brute-force throttle
 * on the password sign-in/up endpoints. It inspects a *clone* of the request so
 * the original body is still intact for Better Auth to consume. See
 * lib/auth-rate-limit.ts for the reasoning (shared proxy IP vs. account keying).
 */
export async function POST(req: NextRequest): Promise<NextResponse | Response> {
  try {
    const limited = await enforceAuthRateLimit(req);
    if (limited) return limited;
    const res = await authPost(req);
    // Server-side login history: see recordCredentialLogin for why this is not
    // left to the client. Awaited so it cannot be cut short when a serverless
    // invocation is frozen right after the response is returned.
    await recordCredentialLogin(req, res);
    return res;
  } catch (err) {
    console.error("[auth][POST] unhandled error (returning 500):", err);
    const message = err instanceof Error ? err.message : "Authentication failed";
    const lower = message.toLowerCase();
    const isMissingDb =
      lower.includes("database_url") ||
      lower.includes("relation") && lower.includes("does not exist") ||
      !process.env.DATABASE_URL;
    // Missing-table is a common first-deploy failure (Neon DB empty).
    const isMissingTables = lower.includes("relation") && lower.includes("does not exist");
    if (isMissingDb || isMissingTables) {
      console.error("[auth][POST] Hint: did you run `npm run db:push` against the Neon DATABASE_URL? Tables may be missing.");
    }
    return NextResponse.json(
      {
        error: isMissingTables
          ? "Database tables missing. Run `npm run db:push` against the Neon DATABASE_URL and redeploy."
          : isMissingDb
            ? "Database is not configured. Set DATABASE_URL in Vercel and redeploy."
            : "Authentication service temporarily unavailable. Please try again.",
        code: isMissingTables ? "MISSING_TABLES" : isMissingDb ? "MISSING_DATABASE_URL" : "AUTH_ERROR",
        details: process.env.NODE_ENV !== "production" ? message.slice(0, 500) : undefined,
      },
      { status: 500 }
    );
  }
}
