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
  const cookies = request.cookies;

  // Fast path: explicit names (covers the __Secure- variants in production).
  for (const name of SESSION_COOKIE_CANDIDATES) {
    if (cookies.has(name)) return true;
  }

  // Fallback: any cookie that after stripping __Secure- / __Host- starts with
  // our prefix or the Better Auth default. Catches cookieCache variants and
  // future naming without hard-coding every shape.
  for (const [name] of cookies as unknown as Iterable<[string, unknown]>) {
    const stripped = name.replace(/^__(?:Secure|Host)-/, "");
    if (
      stripped.startsWith(`${COOKIE_PREFIX}.`) ||
      stripped.startsWith(`${COOKIE_PREFIX}_`) ||
      stripped.startsWith("better-auth.")
    ) {
      return true;
    }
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
