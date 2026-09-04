import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { currentSessionToken, requireUser, unauthorized } from "@/lib/api";
import { listActiveSessions } from "@/lib/queries";

/**
 * GET /api/security/sessions — all active sessions for the signed-in user
 * (newest first), with the current one flagged so the client can label it and
 * guard against signing out the device you are on.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const token = await currentSessionToken(req);
  const sessions = await listActiveSessions(db, user.id, token);
  return NextResponse.json({ sessions });
}
