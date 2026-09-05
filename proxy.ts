import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasSessionCookie } from "@/lib/auth-proxy";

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

  const publicRoutes = ["/", "/login", "/register", "/forgot-password", "/reset-password"];
  const isPublic = publicRoutes.some((r) => pathname === r || pathname.startsWith(r + "/"));

  const hasSession = hasSessionCookie(request);

  // Signed-in users should not see the auth screens.
  if (hasSession && (pathname === "/login" || pathname === "/register")) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  // Everything else requires a session cookie; remember where they were heading.
  if (!hasSession && !isPublic) {
    const url = new URL("/login", request.url);
    url.searchParams.set("redirect", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Protects app routes while excluding static assets and the image optimizer.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
