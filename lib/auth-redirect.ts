export const AUTH_HOME_PATH = "/";

const AUTH_PAGES = new Set(["/login", "/register"]);

/**
 * Restrict post-auth redirects to same-origin app paths.
 *
 * proxy.ts only ever sets a relative pathname in `?redirect=`, but auth screens
 * still sanitize it before navigation so a hand-crafted query string cannot turn
 * a successful sign-in into an open redirect.
 */
export function getPostAuthRedirect(rawRedirect: string | null | undefined): string {
  if (!rawRedirect) return AUTH_HOME_PATH;
  if (!rawRedirect.startsWith("/") || rawRedirect.startsWith("//")) return AUTH_HOME_PATH;

  try {
    const url = new URL(rawRedirect, "http://localhost");
    if (url.origin !== "http://localhost") return AUTH_HOME_PATH;

    const resolved = `${url.pathname}${url.search}${url.hash}` || AUTH_HOME_PATH;
    return AUTH_PAGES.has(url.pathname) ? AUTH_HOME_PATH : resolved;
  } catch {
    return AUTH_HOME_PATH;
  }
}

/** Preserve the redirect target while switching between auth screens. */
export function buildAuthScreenHref(
  pathname: "/login" | "/register",
  rawRedirect: string | null | undefined
): string {
  const redirect = getPostAuthRedirect(rawRedirect);
  if (redirect === AUTH_HOME_PATH) return pathname;

  const params = new URLSearchParams({ redirect });
  return `${pathname}?${params.toString()}`;
}
