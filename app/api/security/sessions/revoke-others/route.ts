import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, requireSession, unauthorized } from "@/lib/api";
import { revokeOtherSessions } from "@/lib/queries";

/**
 * POST /api/security/sessions/revoke-others — "log out everywhere else".
 *
 * Revokes every active session for the signed-in user except the current one,
 * so the device you are on stays signed in. The current session is identified
 * by the request's own (decoded) session token.
 */
export async function POST(req: NextRequest) {
  // One getSession for both the user and the current token.
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();

  // Destructive and reachable from a stolen cookie, so it waits behind
  // two-step like the other security operations.
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "securityOp", `user:${user.id}`);
  if (limited) return limited;

  const revoked = await revokeOtherSessions(db, user.id, token);

  return NextResponse.json({ ok: true, revokedCount: revoked });
}
