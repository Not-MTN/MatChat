import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { enforceAuthRateLimit } from "@/lib/auth-rate-limit";
import { toNextJsHandler } from "better-auth/next-js";

// Better Auth handles its own error logging (see `logger` in lib/auth.ts), so
// this stays the canonical handler. The verbose error-serialization wrapper that
// used to live here was diagnostic scaffolding for the registration bug, which
// is now fixed and covered by `npm run verify:auth`.
const { GET, POST: authPost } = toNextJsHandler(auth);

export { GET };

/**
 * POST — Better Auth's dispatcher for every auth action (sign-in, sign-up,
 * sign-out, session refresh, …).
 *
 * Before delegating to Better Auth we run an account-keyed brute-force throttle
 * on the password sign-in/up endpoints. It inspects a *clone* of the request so
 * the original body is still intact for Better Auth to consume. See
 * lib/auth-rate-limit.ts for the reasoning (shared proxy IP vs. account keying).
 */
export async function POST(req: NextRequest): Promise<NextResponse | Response> {
  const limited = await enforceAuthRateLimit(req);
  if (limited) return limited;
  return authPost(req);
}
