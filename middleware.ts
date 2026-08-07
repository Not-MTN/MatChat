import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasSessionCookie } from "@/lib/auth-proxy";

/**
 * Next.js 16 Proxy (replaces deprecated middleware.ts)
 * 
 * This runs in the Edge runtime.
 * 
 * It ONLY performs lightweight cookie-based routing decisions.
 * 
 * Full session validation + authorization is performed server-side in:
 *   - app/(app)/layout.tsx
 *   - /api/* route handlers
 * 
 * Never import the full @/lib/auth (Better Auth + Drizzle + Neon) here.
 */

export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Always allow auth API routes (Better Auth handles its own logic)
  if (pathname.startsWith("/api/auth")) {
    return NextResponse.next();
  }

  // Public routes that do not require authentication
  const publicRoutes = ["/", "/login", "/register", "/forgot-password", "/reset-password"];
  const isPublic = publicRoutes.some(
    (r) => pathname === r || pathname.startsWith(r + "/")
  );

  // Lightweight cookie presence check (Edge-safe)
  const hasSession = hasSessionCookie(request);

  // If user is logged in and tries to access auth pages → redirect to app
  if (hasSession && (pathname === "/login" || pathname === "/register")) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  // If no session and route is protected → redirect to login
  if (!hasSession && !isPublic) {
    const url = new URL("/login", request.url);
    url.searchParams.set("redirect", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Same matcher as before (protects app routes, excludes static assets)
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
