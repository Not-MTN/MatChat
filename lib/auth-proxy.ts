import type { NextRequest } from "next/server";

/**
 * Proxy/Edge-safe authentication helpers.
 * 
 * IMPORTANT:
 * - This file MUST remain 100% Edge-compatible (no Node-only modules).
 * - It does NOT import @/lib/auth, @/lib/db, better-auth full instance,
 *   drizzle, neon, or any database drivers.
 * - It performs ONLY lightweight cookie presence checks for routing decisions.
 * - Full session validation + authorization ALWAYS happens server-side:
 *   - app/(app)/layout.tsx
 *   - All /api/* routes (users/search, chats, messages)
 * 
 * This separation is required because the full Better Auth + Drizzle + Neon
 * instance cannot be bundled into Vercel Edge Functions.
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
