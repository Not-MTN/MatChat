import { enterRequestScope, logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { accountIsActive } from "@/lib/moderation";
import { emailTaken } from "@/lib/queries";
import { enforceAuthRateLimit, recordCredentialLogin } from "@/lib/auth-rate-limit";
import { requireSession, twoStepLocked, twoStepRequired } from "@/lib/api";
import { isSignUpRequest, precheckSignUp } from "@/lib/signup-precheck";
import { readChangeEmailToken } from "@/lib/email-change-token";
import { emailChangeCompletedEmail } from "@/lib/email-templates";
import { sendEmail } from "@/lib/email";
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

/** Better Auth exposes endpoints independently of our normal API gate. */
async function refuseSuspendedSession(req: NextRequest): Promise<NextResponse | null> {
  if (new URL(req.url).pathname.endsWith("/sign-out")) return null;
  const session = await auth.api.getSession({ headers: req.headers });
  if (session && !(await accountIsActive(db, session.user.id))) {
    return NextResponse.json({ message: "Account unavailable", error: "Account unavailable" }, { status: 403, headers: NO_STORE });
  }
  return null;
}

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

/**
 * GET /api/auth/verify-email, wrapped — the redemption of verification and
 * email-CHANGE links.
 *
 * Ordinary verification tokens pass straight through to Better Auth. A CHANGE
 * token (its payload names a destination address — see
 * lib/email-change-token.ts for why reading it unsigned is safe) gets three
 * things Better Auth's own handler cannot do:
 *
 *   1. **A pre-flight for the race.** The destination was free when the link
 *      was mailed; inboxes are slow, and someone may have registered that
 *      address in the hours since. Better Auth does not re-check at
 *      redemption: it runs `UPDATE users SET email = …` and lets the unique
 *      index refuse — which surfaces as a 500 with an EMPTY body, and because
 *      the JWT keeps verifying until it expires, every later click of the
 *      same link 500s the same way. The link is poisoned with no explanation.
 *      Checking first turns that into one actionable sentence: the address is
 *      taken, your login is unchanged, start again with a different one.
 *   2. **A body for the 500 anyway (TOCTOU backstop).** The check above and
 *      the UPDATE are not one transaction, so the collision can still land
 *      inside Better Auth. When it does, the empty 500 is re-checked and
 *      replaced with the same actionable answer — and any OTHER server
 *      failure gets a real message instead of a blank body a client can only
 *      render as "Something went wrong".
 *   3. **The completion notice to the old inbox.** The request-time tripwire
 *      (app/api/me/email) says a move was STARTED; nothing ever said it
 *      HAPPENED — which is exactly the fact a takeover victim needs, because
 *      from the moment the move completes, password resets go to the other
 *      address and the tripwire's advice ("change your password") is already
 *      too late. Sent only after Better Auth answers `status: true` for this
 *      token, so the signature has been verified by the time the old address
 *      is read from the payload; best-effort, because the redemption itself
 *      succeeded and a dead mail provider must not turn that into an error.
 *
 * Everything that is NOT a change token — including garbage and forged
 * tokens — reaches Better Auth untouched, and its coded 401s (TOKEN_EXPIRED,
 * INVALID_TOKEN, USER_NOT_FOUND, INVALID_USER) pass through for the client to
 * translate (lib/verify-email-copy.ts).
 */
async function verifyEmailGet(req: NextRequest, url: URL): Promise<Response> {
  const change = readChangeEmailToken(url.searchParams.get("token") ?? "");
  if (!change) return authGet(req);

  /**
   * Is this link blocked by the race — the destination claimed by ANOTHER
   * account while the link sat in an inbox?
   *
   * Two conditions, and the second is what keeps an honest answer honest:
   *
   *   • the destination is taken, AND
   *   • the ORIGIN address still resolves to an account — the requester has
   *     not moved, so the move is still pending and genuinely blocked.
   *
   * Without the second condition a SPENT link would be misreported: after a
   * successful redemption the account itself owns the destination (and the
   * origin resolves to nobody), so "taken" alone is true for the one case
   * that is not a race. Delegating that one to Better Auth is correct — it
   * refuses the link (INVALID_TOKEN since 1.7, which binds a change link to
   * the account id; USER_NOT_FOUND before), and the client renders either as
   * "already used, or a newer one replaced it" — the true story.
   *
   * A token whose destination IS its origin (never issued by Better Auth,
   * which refuses same-address changes) is a no-op: skip the check and let
   * delegation answer.
   */
  const blockedByRace = async (): Promise<boolean> => {
    if (change.updateTo === change.email) return false;
    if (!(await emailTaken(db, change.updateTo))) return false;
    return emailTaken(db, change.email);
  };

  if (await blockedByRace()) {
    return changeTargetTaken(change.updateTo);
  }

  const res = await authGet(req);

  if (res.status >= 500) {
    // Better Auth's update hit the unique index (or failed for another
    // reason) and answered an empty-body 500. Re-check the race first: a
    // destination that is NOW taken — with the origin still unmoved — is the
    // one failure we can name exactly.
    if (await blockedByRace()) {
      return changeTargetTaken(change.updateTo);
    }
    const message =
      "The confirmation could not be completed just now. Try the link again; if it keeps failing, sign in and request a new one.";
    logger.error("verify-email redemption failed server-side", undefined, {
      code: "verify_email_redemption_failed",
      status: res.status,
    });
    return NextResponse.json(
      { message, error: message, code: "VERIFY_FAILED" },
      { status: 502, headers: NO_STORE }
    );
  }
  if (!res.ok) return res; // Better Auth's coded refusal — the client maps it.

  // Success. Rebuild the response (the body is consumed to learn whether the
  // redemption really completed) and notify the old address.
  const text = await res.text();
  let completed = false;
  let name: string | null = null;
  try {
    const json = JSON.parse(text) as {
      status?: boolean;
      user?: { name?: string | null } | null;
    };
    completed = json?.status === true;
    name = json?.user?.name ?? null;
  } catch {
    // Non-JSON success (e.g. a redirect answered through some proxy shape):
    // pass it through. Our own links carry no callbackURL, so the JSON branch
    // is the one redemption actually takes.
  }
  if (completed) {
    // No addresses in the log line — the mail itself is the record, and
    // lib/email.ts already logs the send with its subject.
    logger.info("email change completed", { code: "email_change_completed" });
    const body = emailChangeCompletedEmail({ newEmail: change.updateTo, name });
    const result = await sendEmail({ to: change.email, ...body });
    if (!result.ok) {
      logger.error("email-change completion notice could not be delivered", undefined, {
        code: "mail_email_change_completed_undeliverable",
        provider: result.provider ?? "none",
      });
    }
  }
  return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * The one answer for "the destination was claimed after the link was sent" —
 * identical whether the pre-flight or the TOCTOU backstop caught it, so a
 * user (and the verify script) sees one behaviour for one cause. Both
 * `message` and `error` carry it: the browser client reads `message`, other
 * callers read `error`, and a body carrying only one of the two is how auth
 * errors elsewhere in this route once reached users as a generic failure.
 */
function changeTargetTaken(updateTo: string): NextResponse {
  const message = `${updateTo} was registered by another account after this link was sent, so the email change cannot complete. Your login is unchanged — sign in and start the change again with a different address.`;
  return NextResponse.json(
    { message, error: message, code: "CHANGE_TARGET_TAKEN" },
    { status: 409, headers: NO_STORE }
  );
}

export async function GET(req: NextRequest): Promise<NextResponse | Response> {
  // Better Auth handles its own routes, so nothing here passes through the gate in
  // lib/api.ts that mints the correlation id — and an auth failure is precisely the
  // log line you want to be able to follow.
  enterRequestScope(req);
  try {
    const suspended = await refuseSuspendedSession(req);
    if (suspended) return suspended;
    // GET /api/auth/passkey/list-user-passkeys reads account-security state; a
    // two-step-locked session is refused the same way the POSTs are (see
    // refuseLockedPasskeyManagement).
    const lockedManagement = await refuseLockedPasskeyManagement(req);
    if (lockedManagement) return uncacheable(lockedManagement);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/verify-email")) {
      return uncacheable(await verifyEmailGet(req, url));
    }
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
    const suspended = await refuseSuspendedSession(req);
    if (suspended) return suspended;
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
