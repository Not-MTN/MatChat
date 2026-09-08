/**
 * Where a sign-in may send the user afterwards.
 *
 * proxy.ts remembers the page a visitor was heading to (`/login?redirect=…`),
 * and honouring it is the difference between "sign in and lose what you were
 * doing" and a normal login. Honouring it *raw* is an open redirect: `?redirect=
 * https://evil.example` would land a signed-in user — with their session cookie
 * already set — on a page that looks like ours.
 *
 * So the only accepted shape is a root-relative path on this origin. That rules
 * out the three tricks that matter:
 *   • absolute URLs (`https://evil.test/x`)
 *   • protocol-relative (`//evil.test`) — which a browser resolves off the page
 *     origin, so it would otherwise be the one that looks harmless
 *   • backslash and control-character smuggling (`/\\evil.test`, `/x%09`), which
 *     some parsers treat as a scheme separator
 *
 * `new URL(candidate, "http://x")` is the same parser every browser uses, so the
 * check cannot drift from the thing it guards; the extra assertions on the
 * parsed result are what reject the shapes that parse but still leave the origin.
 */

/** Resolve a client-side `router.push` target, or null when it must be ignored. */
export function safeRedirectTarget(raw: string | string[] | undefined | null): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== "string") return null;
  // Reject before parsing: `%2F%2Fevil.test` decodes to `//evil.test`, and
  // a caller who URL-encoded a protocol-relative target is not being helpful.
  if (value.includes("%")) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  // Whitespace, ASCII control characters and backslashes: all three are
  // treated as delimiters by at least one URL parser in the wild.
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.startsWith("/\\") || value.startsWith("/\t")) return null;

  let parsed: URL;
  try {
    parsed = new URL(value, "http://local.test");
  } catch {
    return null;
  }
  // A different origin means the value was not a path after all.
  if (parsed.origin !== "http://local.test") return null;
  if (parsed.hostname !== "local.test") return null;

  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  // Never bounce someone straight back at the auth screens.
  if (path.startsWith("/login") || path.startsWith("/register")) return null;
  if (path.startsWith("/api/")) return null;
  return path;
}
