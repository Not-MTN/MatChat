/**
 * The one list of hosts a *development* server treats as its own.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * Two unrelated-looking pieces of configuration have to agree about the origin
 * a preview is served from:
 *
 *   • next.config.ts `allowedDevOrigins` — which cross-origin hosts may fetch
 *     the dev server's own assets. Get this wrong and the preview renders a
 *     blank shell (every /_next/static chunk is refused).
 *   • lib/auth.ts `trustedOrigins` — which origins may POST to the auth API.
 *     Get this wrong and the shell loads perfectly, the form fills in, and
 *     every sign-in comes back 403 `Invalid origin`.
 *
 * They used to hold separate lists, and the auth side simply never learned about
 * the preview host: the sandbox preview (https://<port>-<id>.e2b.app) was
 * allowed to load the login page and forbidden from using it, so "log in" read
 * as broken on the one surface the sandbox exists to demonstrate. One shared
 * constant is what makes that impossible to reintroduce — a new consumer of this
 * list cannot forget the other one, because there is only one.
 *
 * Entries are HOST patterns, matching how `allowedDevOrigins` is written. Better
 * Auth matches a pattern without a scheme against the request's host, so the
 * same string serves both callers.
 *
 * Production never reads this module: a deploy knows its own origin from
 * BETTER_AUTH_URL / NEXT_PUBLIC_SITE_URL / the VERCEL_* variables, and a
 * wildcard trusted origin in production would be a CSRF hole rather than a
 * convenience.
 */
export const PREVIEW_DEV_ORIGINS: readonly string[] = [
  // The Arena sandbox preview. The subdomain is minted per sandbox and changes
  // on every session, so an exact host can never be configured ahead of time.
  "*.e2b.app",
];

/**
 * Extra patterns from MATCHAT_DEV_ORIGINS (comma-separated), for any other
 * tunnel (ngrok, Cloudflare, a LAN address). Kept separate from the list above
 * so the built-in preview host needs no environment variable at all.
 */
export function extraDevOrigins(raw: string | undefined = process.env.MATCHAT_DEV_ORIGINS): string[] {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
