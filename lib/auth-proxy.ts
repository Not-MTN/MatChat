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

/**
 * Lightweight check: does the request carry a Better Auth session cookie?
 * Used only for coarse-grained route protection / redirects in proxy.
 * 
 * Real auth (DB lookup, expiry, user data) is performed in Node runtime code.
 */
export function hasSessionCookie(request: NextRequest): boolean {
  const cookies = request.cookies;

  // Primary cookie set by Better Auth (with our cookiePrefix + nextCookies plugin)
  if (cookies.has(`${COOKIE_PREFIX}.session_token`)) return true;
  if (cookies.has(`${COOKIE_PREFIX}.session_data`)) return true;

  // Common fallbacks used by Better Auth in different configurations
  if (cookies.has(`${COOKIE_PREFIX}_session_token`)) return true;
  if (cookies.has("better-auth.session_token")) return true;

  // Fallback: any cookie starting with our prefix (catches cookieCache variants)
  for (const [name] of cookies) {
    if (name.startsWith(`${COOKIE_PREFIX}.`) || name.startsWith(`${COOKIE_PREFIX}_`)) {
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
  return (
    request.cookies.get(`${COOKIE_PREFIX}.session_token`)?.value ??
    request.cookies.get(`${COOKIE_PREFIX}.session_data`)?.value ??
    request.cookies.get(`${COOKIE_PREFIX}_session_token`)?.value ??
    null
  );
}
