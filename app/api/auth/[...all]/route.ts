import { enterRequestScope, logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { enforceAuthRateLimit, recordCredentialLogin } from "@/lib/auth-rate-limit";
import { requireSession, twoStepLocked, twoStepRequired } from "@/lib/api";
import { isSignUpRequest, precheckSignUp } from "@/lib/signup-precheck";
import { toNextJsHandler } from "better-auth/next-js";

/**
 * A sign-up is the longest request on this route: rate-limit bookkeeping, a
 * scrypt hash, three inserts, the verification e-mail (awaited — the provider
 * call is bounded at 10 s in lib/email.ts) and the login-history row. On a
 * cold serverless start against a remote Postgres that is a lot to fit into
 * a 10-second default; give it room rather than cut the account creation off
 * halfway (user row written, no session — "the account exists" on retry).
 */
export const maxDuration = 30;

// Better Auth handles its own error logging (see `logger` in lib/auth.ts), so
// this stays the canonical handler. The verbose error-serialization wrapper that
// used to live here was diagnostic scaffolding for the registration bug, which
// is now fixed and covered by `npm run verify:auth`.
const { GET: authGet, POST: authPost } = toNextJsHandler(auth);

const NO_STORE = {
  "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
  pragma: "no-cache",
};

/**
 * The passkey endpoints a locked session must not reach (see the POST handler
 * and docs/PASSKEYS.md). Listing, adding, deleting and renaming passkeys is
 * account-security management, so it is behind the same two-step gate as
 * password change and session revocation. Challenge-generation for the
 * sign-in ceremony is NOT here: signing in is how a locked session becomes an
 * unlocked one.
 */
const PASSKEY_MANAGEMENT_PATHS = new Set([
  "/api/auth/passkey/generate-register-options",
  "/api/auth/passkey/register",
  "/api/auth/passkey/verify-registration",
  "/api/auth/passkey/list-user-passkeys",
  "/api/auth/passkey/delete-passkey",
  "/api/auth/passkey/update-passkey",
]);

/** 423 when the request targets passkey management with a two-step-locked session. */
async function refuseLockedPasskeyManagement(req: NextRequest): Promise<NextResponse | null> {
  if (!PASSKEY_MANAGEMENT_PATHS.has(new URL(req.url).pathname)) return null;
  const { user, token } = await requireSession(req);
  if (user && (await twoStepLocked(req, user.id, token))) return twoStepRequired();
  return null;
}

/**
 * Stamp every authentication response as uncacheable.
 *
 * These responses set session cookies and — for sign-in/sign-up — echo the raw
 * session token in the JSON body so non-browser clients can use bearer auth.
 * Next.js does not cache App Router route handlers itself, but the response
 * travels through CDNs, reverse proxies, and (for the GETs, e.g. `get-session`
 * or the `verify-email` redirect) through anything that obeys HTTP caching
 * semantics. A response with no `Cache-Control` is a response someone else
 * decides about.
 *
 * `no-store` is the only correct answer: a cached copy of this body would be a
 * usable session for whoever read it out of the cache.
 */
function uncacheable(res: Response): Response {
  if (res.headers.get("cache-control")?.includes("no-store")) return res;
  const headers = new Headers(res.headers);
  headers.set("cache-control", "private, no-cache, no-store, max-age=0, must-revalidate");
  // HTTP/1.0 caches (old corporate proxies) ignore Cache-Control entirely.
  headers.set("pragma", "no-cache");
  // Constructing a Response from a body of null is only valid for statuses that
  // forbid a body; 204/205/304 already have none.
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function GET(req: NextRequest): Promise<NextResponse | Response> {
  // Better Auth handles its own routes, so nothing here passes through the gate in
  // lib/api.ts that mints the correlation id — and an auth failure is precisely the
  // log line you want to be able to follow.
  enterRequestScope(req);
  try {
    // GET /api/auth/passkey/list-user-passkeys reads account-security state; a
    // two-step-locked session is refused the same way the POSTs are (see
    // refuseLockedPasskeyManagement).
    const lockedManagement = await refuseLockedPasskeyManagement(req);
    if (lockedManagement) return uncacheable(lockedManagement);
    return uncacheable(await authGet(req));
  } catch (err) {
    logger.error("auth GET failed, answering 500", err, { code: "auth_get_failed" });
    // If the DB is misconfigured this is the signal that would otherwise become
    // an opaque page-level crash on Vercel. Return JSON so the client can show
    // the message instead of "This page couldn't load".
    const message = err instanceof Error ? err.message : "Authentication failed";
    const isMissingDb = /DATABASE_URL/i.test(message) || !process.env.DATABASE_URL;
    // `message` as well as `error`: the browser client surfaces `message`, so a
    // body that only carried `error` reached the user as "Login failed" — which
    // is exactly how a configuration problem stays invisible. See
    // describeAuthError in lib/auth-client.ts.
    const reply = isMissingDb
      ? "Database is not configured. Set DATABASE_URL in Vercel and redeploy."
      : "Authentication service temporarily unavailable. Please try again.";
    return NextResponse.json(
      {
        message: reply,
        error: reply,
        code: isMissingDb ? "MISSING_DATABASE_URL" : "AUTH_ERROR",
        details: process.env.NODE_ENV !== "production" ? message.slice(0, 500) : undefined,
      },
      { status: 500, headers: NO_STORE }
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
  enterRequestScope(req);
  try {
    // Better Auth's own change-email endpoint is enabled for its token machinery
    // (see `user.changeEmail` in lib/auth.ts) but must never be reachable over
    // HTTP: it asks for nothing but a session, and a stolen cookie must not be
    // enough to move the login — and with it every future password reset — to an
    // attacker's inbox. The only path is POST /api/me/email, which re-verifies
    // the current password, rate limits per account, and notifies the old
    // address. Server-side callers (that route) use `auth.api.changeEmail`
    // directly and never pass through here.
    if (new URL(req.url).pathname.endsWith("/change-email")) {
      return NextResponse.json(
        {
          message: "Changing your login email requires password confirmation. Use /api/me/email.",
          error: "Changing your login email requires password confirmation. Use /api/me/email.",
        },
        { status: 403, headers: NO_STORE }
      );
    }
    // Same shape of guard for passkey management: a passkey outlives the
    // session that made it, so planting one on an account is persistence —
    // and a session that has not cleared two-step must not be able to. The
    // sign-in ceremony itself (/passkey/generate-authenticate-options,
    // /passkey/authenticate, /passkey/verify-authentication) is deliberately
    // NOT gated: it is how a legitimate user gets back in.
    const lockedManagement = await refuseLockedPasskeyManagement(req);
    if (lockedManagement) return uncacheable(lockedManagement);
    const limited = await enforceAuthRateLimit(req);
    // Wrapped too: a 429 or a fail-closed 503 with no cache directive is a body a
    // shared proxy is free to store and then serve to everyone else on that route
    // for the rest of its life — a cached refusal is a self-inflicted outage.
    if (limited) return uncacheable(limited);
    // Registration: say "that username is taken" (or malformed) in words,
    // before Better Auth turns the unique-index violation into a generic
    // "Failed to create user". Also normalises the handle. See lib/signup-precheck.ts.
    let upstream: Request = req;
    if (isSignUpRequest(req)) {
      const pre = await precheckSignUp(req);
      if (pre.kind === "refuse") return uncacheable(pre.response);
      upstream = pre.request;
    }
    const res = await authPost(upstream);
    // Server-side login history: see recordCredentialLogin for why this is not
    // left to the client. Awaited so it cannot be cut short when a serverless
    // invocation is frozen right after the response is returned.
    await recordCredentialLogin(req, res);
    return uncacheable(res);
  } catch (err) {
    logger.error("auth POST failed, answering 500", err, { code: "auth_post_failed" });
    const message = err instanceof Error ? err.message : "Authentication failed";
    const lower = message.toLowerCase();
    const isMissingDb =
      lower.includes("database_url") ||
      lower.includes("relation") && lower.includes("does not exist") ||
      !process.env.DATABASE_URL;
    // Missing-table is a common first-deploy failure (Neon DB empty).
    const isMissingTables = lower.includes("relation") && lower.includes("does not exist");
    if (isMissingDb || isMissingTables) {
      logger.error("auth POST looks like an unprovisioned database — run `npm run db:push` (or the deploy migrator) against DATABASE_URL", {
              code: "auth_db_unprovisioned",
            });
    }
    // `message` as well as `error` — see the note in the GET handler above.
    const reply = isMissingTables
      ? "Database tables missing. Run `npm run db:push` against the Neon DATABASE_URL and redeploy."
      : isMissingDb
        ? "Database is not configured. Set DATABASE_URL in Vercel and redeploy."
        : "Authentication service temporarily unavailable. Please try again.";
    return NextResponse.json(
      {
        message: reply,
        error: reply,
        code: isMissingTables ? "MISSING_TABLES" : isMissingDb ? "MISSING_DATABASE_URL" : "AUTH_ERROR",
        details: process.env.NODE_ENV !== "production" ? message.slice(0, 500) : undefined,
      },
      { status: 500, headers: NO_STORE }
    );
  }
}
