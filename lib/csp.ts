/**
 * Content-Security-Policy for the HTML shell.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * The file-serving routes have carried CSP for a long time, but the app shell
 * shipped no policy at all — an injected script in one message render had the
 * whole browser to play with. This module builds the one policy for every HTML
 * page, and proxy.ts attaches it (see the nonce contract below).
 *
 * ── THE NONCE CONTRACT ───────────────────────────────────────────────────────
 * script-src is nonce-based, not `'unsafe-inline'`-based. proxy.ts mints a
 * fresh random nonce per request, puts it in the CSP header it returns, and
 * also forwards the CSP as a request header. Next.js (16) reads that header
 * during render and stamps the nonce onto every script element it emits —
 * framework bootstrap, route chunks, and the inline theme script in
 * app/layout.tsx alike. The result: only scripts this server actually wrote
 * this response execute; anything an attacker smuggles into the page has no
 * nonce and is dead. `strict-dynamic` keeps dynamically-imported chunks
 * working. Static pages have no nonce (they are rendered at build time), so
 * every page that can be statically optimized must carry
 * `export const dynamic = "force-dynamic"` — the verify harness enforces that
 * for the two auth pages that otherwise would be.
 *
 * ── WHAT IS DELIBERATELY LOOSE, AND WHY ──────────────────────────────────────
 * • style-src keeps `'unsafe-inline'`: React writes styles through the CSSOM
 *   (`el.style.*`), which CSP does not govern, but server-rendered style
 *   attributes and framer-motion's SSR output would break without it. Style
 *   injection is a far weaker primitive than script injection.
 * • img/media-src allow `https:` because avatar photos, GIFs (GIPHY/Tenor)
 *   and the music catalog live on operator-configured object stores and
 *   providers. Browsers still block active content (scripts) from those
 *   origins; the wildcard covers passive subresources only.
 * • connect-src allows `https:` because presigned S3 PUTs go straight from
 *   the browser to the bucket. Same rationale, same class of risk.
 * • In development, `'unsafe-eval'` is required by React itself (error-stack
 *   reconstruction) and ws:/wss: by the HMR socket. Neither appears in the
 *   production policy — Next.js and React do not use eval in production.
 * • frame-ancestors defaults to 'none' in production (the shell should not be
 *   frameable); it is omitted in development because the sandbox preview is
 *   served inside a cross-origin iframe. An operator embedding the app
 *   deliberately sets MATCHAT_CSP_FRAME_ANCESTORS (comma-separated sources,
 *   e.g. `https://intranet.example`) — an unquoted URL is treated as a source
 *   list entry and sent through as written.
 *
 * See docs/CSP.md for the full rationale and how to verify the header live.
 */

/** A fresh nonce per response. crypto.randomUUID is per-request unpredictable. */
export function mintNonce(): string {
  return Buffer.from(crypto.randomUUID()).toString("base64");
}

function frameAncestorsFromEnv(): string[] | null {
  const raw = process.env.MATCHAT_CSP_FRAME_ANCESTORS;
  if (!raw) return null;
  const sources = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return sources.length > 0 ? sources : null;
}

/**
 * Build the policy. `isDev` selects the development allowances (unsafe-eval,
 * ws:/wss:, no frame-ancestors, no upgrade-insecure-requests — the last one
 * would upgrade the dev server's own http subresources to https and break the
 * page).
 */
export function buildCspHeader(nonce: string, isDev: boolean): string {
  const scriptExtra = isDev ? " 'unsafe-eval'" : "";
  const connectExtra = isDev ? " ws: wss:" : "";
  const frameAncestors =
    frameAncestorsFromEnv() ?? (isDev ? [] : ["'none'"]);
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${scriptExtra}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    `connect-src 'self' https:${connectExtra}`,
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "worker-src 'self' blob:",
    ...(frameAncestors.length > 0 ? [`frame-ancestors ${frameAncestors.join(" ")}`] : []),
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ];
  return directives.join("; ") + ";";
}
