import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireSession, unauthorized } from "@/lib/api";
import { listActiveSessions } from "@/lib/queries";

/**
 * GET /api/security/sessions — all active sessions for the signed-in user
 * (newest first), with the current one flagged so the client can label it and
 * guard against signing out the device you are on.
 */
export async function GET(req: NextRequest) {
  // One getSession for both the user and the current token.
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();

  const sessions = await listActiveSessions(db, user.id, token);
  return NextResponse.json({ sessions });
}
