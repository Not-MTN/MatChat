import { NextRequest, NextResponse } from "next/server";
import { cookies, headers } from "next/headers";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { accountIsActive } from "@/lib/moderation";
import { looksLikeSessionCookie } from "@/lib/auth-proxy";
import { enterRequestScope, logger } from "@/lib/log";
import { safeRedirectTarget } from "@/lib/safe-redirect";

/**
 * GET /api/session/expire?redirect=<path>
 *
 * The one place that is allowed to throw a session cookie away, and it does so
 * only after asking the database whether that cookie still means anything.
 *
 * ── WHY THIS ROUTE EXISTS ───────────────────────────────────────────────────
 * proxy.ts may only look at cookie *presence* (see lib/auth-proxy.ts), so it
 * sends anyone carrying a session cookie away from the auth screens and lets
 * everything else through to the app shell — and the app shell, which CAN
 * validate the cookie, answers a dead one with a redirect to /login?stale=1.
 *
 * Nobody ever deleted the cookie itself. proxy.ts deliberately declines to (a
 * URL flag anyone can write must not be able to sign a visitor out), and a
 * Server Component cannot set cookies at all, so the app shell only ever
 * reported the death without burying the body.
 *
 * A dead cookie that stays in the browser is not a cosmetic problem, it is a
 * wall: every later request still carries it, so every request keeps being
 * treated as signed-in-but-invalid. The visible symptom was that **sign-up was
 * unreachable** — /register bounced to "/", "/" bounced to /login?stale=1, and
 * the login page's own "Create one" link went back to /register and started the
 * round trip again. The visitor read "Your session has ended — sign in again"
 * on a page they reached while trying to make their first account, and no click
 * on it led anywhere else.
 *
 * This route closes that by re-validating and, when the session really is gone,
 * clearing the cookie so the very next request is an ordinary anonymous one.
 *
 * ── WHY IT IS NOT A LOGOUT ENDPOINT ─────────────────────────────────────────
 * It reads the session the same way the app shell does and deletes nothing when
 * the session is valid, and nothing when the check itself failed. So:
 *
 *   • a valid session   → cookies untouched, visitor sent on their way;
 *   • no cookie at all  → nothing to clear and nothing ended: a plain auth
 *                         screen, with no "your session has ended" notice;
 *   • a dead cookie     → cookies cleared (they were already worthless);
 *   • the check threw   → cookies untouched. A database blip must not sign
 *                         everybody out; that is a stricter rule than the one
 *                         the app shell applies, because the shell only
 *                         *redirects* while this route *destroys a credential*.
 *
 * Because the decision comes from the session and not from the query string,
 * `/api/session/expire` cannot be pointed at somebody as a forced logout: the
 * worst an attacker can do is send their victim through a redirect that changes
 * nothing. The `redirect` parameter is a destination, and it is checked the
 * same way every other post-auth destination is (lib/safe-redirect.ts).
 *
 * ── WHY A ROUTE HANDLER AND NOT THE LAYOUT ──────────────────────────────────
 * `cookies()` is writable in a Route Handler and read-only in a Server
 * Component, so the app shell physically cannot do this itself. It redirects
 * here instead (app/(app)/layout.tsx), and so does proxy.ts when it bounces a
 * cookie-carrier off /login or /register.
 */

/**
 * Pages that need no session. Matched by EXACT string equality against this
 * list rather than through safeRedirectTarget, which refuses /login and
 * /register on purpose (it exists to stop a redirect *bouncing back* into the
 * auth screens). Equality against literals cannot be smuggled past — there is
 * no traversal, encoding or parser trick that makes `"/re../register"` equal
 * `"/register"`.
 */
const AUTH_SCREENS: ReadonlySet<string> = new Set([
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
]);

const NO_STORE = {
  "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
  pragma: "no-cache",
} as const;

/**
 * Redirect to a path on THIS site, with a relative `Location`.
 *
 * `NextResponse.redirect` only accepts an absolute URL, and the obvious way to
 * build one — `new URL(to, request.nextUrl.origin)` — is wrong everywhere
 * except on a platform that rewrites the request URL for us. In a Route
 * Handler that origin is the address the SERVER is listening on, not the
 * address the browser used: behind a reverse proxy, in a container, or on a
 * tunnelled preview it is `http://0.0.0.0:3000` or `https://localhost:3000`,
 * and this route answered `Location: https://0.0.0.0:3000/login?stale=1`. The
 * browser followed it off the site. That turned "your session ended" — the one
 * moment this route exists for — into a connection error with no way back.
 *
 * A relative reference (RFC 9110 §10.2.2) has no such failure mode: the
 * browser resolves it against the URL it actually requested, whatever sits in
 * between. Every caller passes a root-relative path — a literal auth screen or
 * the output of safeRedirectTarget — so there is no host for anyone to
 * influence; the guard below makes that a property of this function rather
 * than of its callers.
 */
function redirectTo(path: string): NextResponse {
  // One leading slash, and not a second slash OR backslash after it: browsers
  // read `/\host` as `//host`, which is another site.
  const location = /^\/(?![/\\])/.test(path) ? path : "/";
  return new NextResponse(null, { status: 307, headers: { ...NO_STORE, location } });
}

/** Drop every cookie that looks like one of our session cookies. */
async function clearSessionCookies(request: NextRequest): Promise<number> {
  const jar = await cookies();
  let cleared = 0;
  for (const cookie of request.cookies.getAll()) {
    if (!looksLikeSessionCookie(cookie.name)) continue;
    /**
     * The attributes have to mirror the ones Better Auth set, or the browser
     * will not match the cookie to delete. Two details that matter:
     *
     *   • `__Secure-` / `__Host-` prefixed names (every production session —
     *     lib/auth.ts sets useSecureCookies from NODE_ENV) are REJECTED by
     *     browsers unless the Set-Cookie carries `Secure`. `cookies().delete()`
     *     does not add it, which would make the deletion silently fail on
     *     exactly the deployment this route exists for.
     *   • Path=/ matches how they were written, so the deletion hits the same
     *     cookie the browser sends.
     */
    const secure = cookie.name.startsWith("__Secure-") || cookie.name.startsWith("__Host-");
    jar.set(cookie.name, "", {
      maxAge: 0,
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure,
    });
    cleared += 1;
  }
  return cleared;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  enterRequestScope(request);

  const raw = request.nextUrl.searchParams.get("redirect");
  // An auth screen the visitor was actually trying to reach (exact match), or a
  // private path that has been through the usual open-redirect check.
  const screen = raw !== null && AUTH_SCREENS.has(raw) ? raw : null;
  const target = screen ?? safeRedirectTarget(raw);

  let session: Awaited<ReturnType<typeof auth.api.getSession>> | null = null;
  let checked = false;
  try {
    session = await auth.api.getSession({ headers: await headers() });
    if (session && !(await accountIsActive(db, session.user.id))) session = null;
    checked = true;
  } catch (err) {
    // A database that cannot be reached is NOT evidence that the session is
    // dead. Log it and fall through to the login page with the cookie intact.
    logger.error("session-expiry check failed — leaving the cookie alone", err, {
      code: "session_expire_check_failed",
    });
  }

  if (session) {
    // Nothing to expire. Send them where they were heading, unless that was an
    // auth screen — a signed-in visitor does not need the login or sign-up
    // form, and bouncing them back at it would start a redirect loop with
    // proxy.ts, which is what sent them here.
    const to = target && !screen ? target : "/";
    return redirectTo(to);
  }

  // A visitor who arrived with no session cookie has no session that could have
  // ended. This is every first visit to "/": the app shell sends anyone it does
  // not recognise through here, and it cannot tell "never signed in" from
  // "signed out a moment ago". Telling a newcomer "Your session has ended —
  // sign in again" on the first page they ever see is simply untrue, and the
  // `stale=1` loop-breaker below is not needed for them either: proxy.ts only
  // bounces a request off the auth screens when it carries a cookie.
  if (!request.cookies.getAll().some((cookie) => looksLikeSessionCookie(cookie.name))) {
    if (screen !== null) return redirectTo(screen);
    return redirectTo(target && target !== "/" ? `/login?redirect=${encodeURIComponent(target)}` : "/login");
  }

  const cleared = checked ? await clearSessionCookies(request) : 0;
  if (cleared > 0) {
    logger.info("expired session cookie cleared", { code: "session_cookie_cleared", cleared });
  }

  // Where the browser goes now that the cookie is out of the way:
  //   • the auth screen it asked for — this is the whole point, /register must
  //     open instead of bouncing;
  //   • anything else: the login form, still explaining, destination preserved.
  //
  // Every one of these carries `?stale=1`, and that is the loop-breaker rather
  // than a message. Clearing the cookie is what actually fixes the visit, but a
  // deletion the browser declines to honour (a mismatched attribute, a jar that
  // ignores it) would send the next request straight back through proxy.ts and
  // its cookie-presence check — the round trip that made /register unreachable
  // in the first place, and the shape of failure this repo already shipped once
  // as ERR_TOO_MANY_REDIRECTS. proxy.ts lets an auth screen through when this
  // flag is present, so the second pass renders the page instead of bouncing:
  // one hop is the ceiling, whatever the browser does with the Set-Cookie.
  const to =
    screen === null
      ? `/login?stale=1${target ? `&redirect=${encodeURIComponent(target)}` : ""}`
      : `${screen}?stale=1`;
  return redirectTo(to);
}
