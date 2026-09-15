import type { NextRequest } from "next/server";

/**
 * Lightweight authentication helpers for proxy.ts.
 *
 * IMPORTANT:
 * - This file does NOT import @/lib/auth, @/lib/db, the Better Auth instance,
 *   drizzle, neon, or any database driver.
 * - It performs ONLY cookie-presence checks for coarse routing decisions.
 * - Full session validation + authorization ALWAYS happens server-side:
 *   - app/(app)/layout.tsx
 *   - every /api/* route (via requireUser in lib/api.ts)
 *
 * Rationale: Next.js documents that proxy may be invoked separately from render
 * code and even deployed to a CDN, so it should stay small and free of shared
 * mutable state. A cookie-presence check is also deliberately NOT an
 * authorization decision — it only avoids rendering a page that the server-side
 * guard would immediately reject. The cookie is re-validated against the
 * database on every real request.
 *
 * (Proxy runs on the Node.js runtime in Next 16, so this split is a design
 * choice, not an Edge-bundling constraint as an earlier comment claimed.)
 */

const COOKIE_PREFIX = "matchat";

const SECURE_PREFIXES = ["", "__Secure-", "__Host-"] as const;

function allCookieNames(base: string): string[] {
  return SECURE_PREFIXES.map((p) => `${p}${base}`);
}

const SESSION_COOKIE_CANDIDATES = [
  ...allCookieNames(`${COOKIE_PREFIX}.session_token`),
  ...allCookieNames(`${COOKIE_PREFIX}.session_data`),
  ...allCookieNames(`${COOKIE_PREFIX}_session_token`),
  ...allCookieNames("better-auth.session_token"),
];

/**
 * True for any cookie name shaped like one of ours, prefixed or not.
 *
 * Exported for the one place that has to *remove* these cookies
 * (app/api/session/expire/route.ts): Better Auth's name depends on the cookie
 * prefix and on whether the build is production (`__Secure-…`), and a second
 * list of names written anywhere else is a list that will be missing one.
 */
export function looksLikeSessionCookie(name: string): boolean {
  if (SESSION_COOKIE_CANDIDATES.includes(name)) return true;
  const stripped = name.replace(/^__(?:Secure|Host)-/, "");
  return (
    stripped.startsWith(`${COOKIE_PREFIX}.`) ||
    stripped.startsWith(`${COOKIE_PREFIX}_`) ||
    stripped.startsWith("better-auth.")
  );
}

/**
 * Query flag that breaks the redirect loop between this file and the app shell.
 *
 * ── THE LOOP IT PREVENTS ─────────────────────────────────────────────────────
 * proxy.ts is allowed to look at cookie *presence* only, so it sends anyone
 * carrying a session cookie away from /login, and app/(app)/layout.tsx is the
 * authority that validates that cookie against the database. When the two
 * disagree — the cookie is expired, revoked on another device, signed with a
 * key the process no longer has (every dev-server restart: the development
 * secret is generated per process, see lib/secrets.ts), or belongs to a
 * database that has since been reseeded — the browser is sent:
 *
 *     /login → / → /login → / → …      (307 every hop)
 *
 * which a browser eventually reports as ERR_TOO_MANY_REDIRECTS. The login page
 * never renders, so the visitor cannot sign in again, and cannot even clear the
 * cookie by hand — "login is broken" with the auth code perfectly healthy.
 *
 * The flag is how the layout says "I checked this session and it is not valid":
 * proxy.ts then lets /login through, and the dead cookie is replaced the moment
 * the visitor signs in again (same name, same path — the new one wins).
 *
 * proxy.ts deliberately does NOT clear the cookie here. It cannot verify the
 * flag for itself (that would need the database, which this layer must not
 * touch), so acting on it would mean a URL anyone can write —
 * `/login?stale=1` — being able to log a signed-in visitor out. A flag that
 * only changes what is rendered costs nothing to be liberal about; one that
 * destroys a credential is not something a cookie-presence check gets to do.
 */
export const STALE_SESSION_PARAM = "stale";
export const STALE_SESSION_VALUE = "1";

/** True when a rejected session is what sent the browser here. */
export function isStaleSessionRequest(request: NextRequest): boolean {
  return request.nextUrl.searchParams.get(STALE_SESSION_PARAM) === STALE_SESSION_VALUE;
}

/**
 * Request header proxy.ts stamps with the path the browser asked for.
 *
 * The app shell needs it for the case proxy.ts cannot see: a request that
 * *looked* authenticated (the cookie was there) and only turned out not to be
 * once the session was validated. proxy.ts never emitted a `?redirect=` for it,
 * so without this header an expired session on a deep link silently loses the
 * destination. It is a routing hint, never an authorization decision — the
 * login page runs it through safeRedirectTarget like any other candidate.
 */
export const REQUEST_PATH_HEADER = "x-matchat-path";

/**
 * Lightweight check: does the request carry a Better Auth session cookie?
 * Used only for coarse-grained route protection / redirects in proxy.
 * 
 * Real auth (DB lookup, expiry, user data) is performed in Node runtime code.
 *
 * NOTE: In production `useSecureCookies: true` causes Better Auth to prefix
 * cookies with `__Secure-` (e.g. `__Secure-matchat.session_token`). That
 * variant is checked explicitly here — the previous version only looked for the
 * unprefixed name and treated every production session as unauthenticated,
 * which made Vercel logins appear to "not work" (proxy kept redirecting back
 * to /login even with a valid session).
 */
export function hasSessionCookie(request: NextRequest): boolean {
  for (const [name] of request.cookies as unknown as Iterable<[string, unknown]>) {
    if (looksLikeSessionCookie(name)) return true;
  }
  return false;
}

/**
 * Optional: extract raw token (for future advanced use).
 * Not used for security decisions here — server always re-validates.
 */
export function getSessionToken(request: NextRequest): string | null {
  for (const name of SESSION_COOKIE_CANDIDATES) {
    const v = request.cookies.get(name)?.value;
    if (v) return v;
  }
  // Last resort: first cookie that looks like a session token.
  try {
    for (const [name] of request.cookies as unknown as Iterable<[string, unknown]>) {
      const stripped = name.replace(/^__(?:Secure|Host)-/, "");
      if (
        (stripped.includes(COOKIE_PREFIX) || stripped.includes("better-auth")) &&
        (stripped.includes("session_token") || stripped.includes("session_data"))
      ) {
        const v = request.cookies.get(name)?.value;
        if (v) return v;
      }
    }
  } catch {
    // ignore iteration errors
  }
  return null;
}
