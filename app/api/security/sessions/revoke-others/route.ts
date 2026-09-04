import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { currentSessionToken, requireUser, unauthorized } from "@/lib/api";
import { revokeOtherSessions } from "@/lib/queries";

/**
 * POST /api/security/sessions/revoke-others — "log out everywhere else".
 *
 * Revokes every active session for the signed-in user except the current one,
 * so the device you are on stays signed in. The current session is identified
 * by the request's own (decoded) session token.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const token = await currentSessionToken(req);
  const revoked = await revokeOtherSessions(db, user.id, token);

  return NextResponse.json({ ok: true, revokedCount: revoked });
}
