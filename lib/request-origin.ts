/**
 * The origins this very request was addressed to — i.e. `scheme://host` for the
 * host the client connected to.
 *
 * ── WHY IT MATTERS ───────────────────────────────────────────────────────────
 * Better Auth refuses any cookie-bearing POST whose `Origin` is not in
 * `trustedOrigins`, which is the CSRF guard that stops another site from driving
 * a signed-in session. That list, though, is built from configuration
 * (BETTER_AUTH_URL / NEXT_PUBLIC_SITE_URL / the VERCEL_* variables), so it only
 * contains the address the OPERATOR had in mind. Serve the app from any other
 * address it is perfectly happy to answer GETs on — a custom domain, a second
 * Vercel alias, an IP, a self-hosted reverse proxy — and every sign-in and
 * sign-up POST comes back 403 `Invalid origin` while the pages themselves render
 * normally. That reads as "login is broken in the product", with nothing in the
 * UI to explain it.
 *
 * A request whose `Origin` is the host it was addressed to is not cross-site:
 * the browser is on a page this very deployment served, talking back to this
 * very deployment. So its own origin may be trusted with no configuration. The
 * guard is untouched where it matters — a request from another site carries THAT
 * site's origin, and no header a browser sets can make it match our host.
 *
 * ── ONLY `Host`, NEVER `X-Forwarded-*` ───────────────────────────────────────
 * The forwarded headers are deliberately NOT consulted, although they are the
 * tempting way to learn the "public" host behind a proxy.
 *
 * `X-Forwarded-Host` is settable from a page: it is not one of fetch()'s
 * forbidden header names, so `fetch(our-origin, { headers: { "X-Forwarded-Host":
 * "evil.example" } })` arrives exactly like a proxy's rewrite, and the script's
 * real `Origin: https://evil.example` would then match a host we just decided to
 * trust. That is a CSRF bypass, and this check is the thing it bypasses.
 *
 * `Host` cannot be forged by a browser — it is the address the request was
 * actually sent to, which is precisely the definition of same-origin. A proxy
 * that rewrites Host is the one case this misses, and that deployment has
 * BETTER_AUTH_URL to describe itself (which is what the variable is for).
 *
 * ── SCHEME ───────────────────────────────────────────────────────────────────
 * The host is the security boundary, not the scheme: `http://chat.example` and
 * `https://chat.example` are the same site, and this check exists to stop
 * *another site*, never a scheme change on our own host.
 *
 * The scheme cannot be recovered reliably here in any case. A client on https
 * routinely arrives over an internal http hop, and `x-forwarded-proto` reports
 * the hop the app can see, not the browser's: the sandbox preview describes
 * itself with `x-forwarded-proto: http` while the page itself is https, so
 * reading the scheme from there refused the very requests this module exists to
 * allow. Both schemes for this host are therefore returned.
 */

/** First entry of a comma-separated host header, or null. */
function firstHost(value: string | null): string | null {
  if (!value) return null;
  return (value.split(",")[0]?.trim() ?? "") || null;
}

/** The host the client addressed, or null when the header is missing. */
export function requestHost(request?: { headers: Headers } | null): string | null {
  if (!request) return null;
  return firstHost(request.headers.get("host"));
}

/**
 * Every origin equivalent to "this request's own address", or [] when the
 * request carries no usable host.
 */
export function ownOrigins(request?: { headers: Headers; url: string } | null): string[] {
  const host = requestHost(request);
  if (!host) return [];

  // A misconfigured proxy can put a whole URL in the Host header.
  let hostname = host;
  let hostScheme: string | null = null;
  if (host.includes("://")) {
    try {
      const parsed = new URL(host);
      hostname = parsed.host;
      hostScheme = parsed.protocol.replace(/:$/, "");
    } catch {
      return [];
    }
  }

  const schemes = hostScheme ? [hostScheme, hostScheme === "https" ? "http" : "https"] : ["https", "http"];

  const origins: string[] = [];
  for (const scheme of schemes) {
    try {
      origins.push(new URL(`${scheme}://${hostname}`).origin);
    } catch {
      // A host that is not URL-safe contributes nothing.
    }
  }
  return Array.from(new Set(origins));
}
