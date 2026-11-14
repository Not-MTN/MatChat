import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  REQUEST_PATH_HEADER,
  hasSessionCookie,
  isStaleSessionRequest,
} from "@/lib/auth-proxy";
import { safeRedirectTarget } from "@/lib/safe-redirect";
import { buildCspHeader, mintNonce } from "@/lib/csp";

/**
 * Next.js 16 Proxy — the replacement for the deprecated `middleware.ts`
 * convention (the build warns and suggests `npx @next/codemod middleware-to-proxy`).
 *
 * Runs on the Node.js runtime by default; the `runtime` segment config is not
 * available in proxy files and setting it throws. The previous version of this
 * file claimed it ran in the Edge runtime, which was incorrect for Next 16.
 *
 * It performs ONLY lightweight cookie-based routing decisions. Per the Next.js
 * docs, proxy may be invoked separately from render code (and even deployed to a
 * CDN), so it should not rely on shared mutable state or heavy modules.
 *
 * Full session validation and authorization always happen server-side:
 *   - app/(app)/layout.tsx
 *   - every /api/* route handler (via requireUser in lib/api.ts)
 *
 * Never import @/lib/auth or @/lib/db here.
 */

/**
 * Every HTML page answer carries the shell CSP (lib/csp.ts) — and the request
 * forwarded to the renderer carries the same header, so Next.js can extract
 * the nonce and stamp it on the scripts it emits. Two headers, one purpose:
 * the browser enforces the policy, the renderer honours the nonce.
 */
function withShellCsp(request: NextRequest): NextResponse {
  const nonce = mintNonce();
  const csp = buildCspHeader(nonce, process.env.NODE_ENV === "development");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  // Stamped (not merely forwarded) so a client cannot choose it: the app shell
  // reads this to rebuild `?redirect=` when a session it trusted turned out to
  // be dead — see REQUEST_PATH_HEADER.
  requestHeaders.set(REQUEST_PATH_HEADER, request.nextUrl.pathname);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // API routes must answer with JSON status codes, not redirects. Redirecting an
  // unauthenticated /api/* call to /login makes fetch() follow the redirect and
  // receive HTML with status 200, so res.ok is true and callers parse a login
  // page as JSON. Every handler already returns a proper 401 via requireUser.
  // (Better Auth's /api/auth also falls under here and does its own routing.)
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // The service worker and the manifest must stay publicly fetchable. A browser
  // re-fetches /sw.js on its own schedule, outside any page context, and if that
  // request is redirected to an HTML login page the worker fails to update (and
  // registration fails outright when the session has lapsed). Neither file
  // contains anything private.
  if (pathname === "/sw.js" || pathname === "/manifest.webmanifest") {
    return NextResponse.next();
  }

  // Demo audio (public/demo-audio) is the offline demo catalog — no private
  // data. It must stay streamable even with a lapsed session: the <audio>
  // element re-fetches range requests on its own, and redirecting one to the
  // login page HTML would surface as a playback error on a still-open player.
  if (pathname.startsWith("/demo-audio/")) {
    return NextResponse.next();
  }

  const publicRoutes = [
    "/",
    "/login",
    /*
     * The 404 has to be reachable while signed out.
     *
     * Every unknown path is redirected to /login by the rule below, so a mistyped
     * URL and an expired invite link both landed on a sign-in form — the app's
     * own not-found page existed but nothing could reach it without a session,
     * which is exactly the audience that hits a dead link. This is a Next.js
     * *route* (`app/not-found.tsx` serves the 404 body at this path when a route
     * calls notFound()), so it is not catch-all: only this literal path escapes
     * the gate.
     */
    "/_not-found",
    "/register",
    "/forgot-password",
    "/reset-password",
    // The verification link is often opened in a fresh browser or on a phone
    // where nobody is signed in yet. Redirecting that click to /login would eat
    // the token, and the page exists to say so.
    "/verify-email",
  ];
  const isPublic = publicRoutes.some((r) => pathname === r || pathname.startsWith(r + "/"));

  const hasSession = hasSessionCookie(request);

  // A session cookie the server has ALREADY rejected, arriving back here with
  // the signal app/(app)/layout.tsx sets after getSession() found nothing.
  // Without this the two rules below bounce the request between /login and /
  // until the browser gives up on ERR_TOO_MANY_REDIRECTS, and the login form —
  // the one page that could fix the dead cookie — is the page nobody can reach.
  // The whole story is on STALE_SESSION_PARAM in lib/auth-proxy.ts.
  const sessionRejected = isStaleSessionRequest(request);

  // Signed-in users should not see the auth screens. Honour the page they were
  // aiming at (see lib/safe-redirect) instead of dropping them on the home
  // route, so a deep link that bounced through /login still lands in one hop.
  // (Never for a rejected session: the cookie is a hint, not a fact, and it is
  // exactly the hint that is wrong in that case.)
  //
  // The bounce goes through /api/session/expire rather than straight to "/", and
  // that is what makes the auth screens reachable with a dead cookie. This
  // layer can only see that a cookie EXISTS, so "signed in" here is a guess;
  // when the guess is wrong the old direct bounce sent the browser to "/", the
  // app shell rejected the session there, and the visitor arrived at
  // /login?stale=1 — with the cookie still in the jar, so the "Create one" link
  // on that page restarted the round trip and /register could never be opened.
  // The expiry route validates the cookie against the database and clears it if
  // it is worthless, then serves the page that was asked for: a live session
  // still lands in the app in one hop, a dead one lands on the sign-up form.
  if (hasSession && !sessionRejected && (pathname === "/login" || pathname === "/register")) {
    const target = safeRedirectTarget(request.nextUrl.searchParams.get("redirect"));
    const expiryCheck = new URL("/api/session/expire", request.url);
    expiryCheck.searchParams.set("redirect", target ?? pathname);
    return NextResponse.redirect(expiryCheck);
  }

  // Everything else requires a session cookie; remember where they were heading.
  if (!hasSession && !isPublic) {
    const url = new URL("/login", request.url);
    url.searchParams.set("redirect", pathname);
    return NextResponse.redirect(url);
  }

  // A page the browser is about to render: attach the shell CSP (with a fresh
  // nonce) to both the forwarded request and the response. API routes, the
  // service worker, the manifest, demo audio and static assets all returned
  // above, so anything reaching here is HTML.
  //
  // The dead cookie itself is left alone on purpose: this layer cannot verify
  // that it *is* dead, and a URL flag anyone can write must never be able to
  // sign somebody out. It is replaced the moment they sign in again, which is
  // the only thing that was ever going to fix it.
  return withShellCsp(request);
}

export const config = {
  // Protects app routes while excluding static assets and the image optimizer.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
