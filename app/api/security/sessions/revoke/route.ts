import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { revokeUserSession } from "@/lib/queries";
import { revokeSessionSchema } from "@/lib/validation";

/**
 * POST /api/security/sessions/revoke — sign a single session (device) out.
 *
 * Only sessions belonging to the caller can be revoked. This is allowed to
 * revoke the *current* session too — that just logs the current device out;
 * clients should treat a revoked current session as "log me out".
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "securityOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, revokeSessionSchema);
  if (!parsed.ok) return parsed.response;

  const removed = await revokeUserSession(db, user.id, parsed.data.sessionId);
  if (!removed) return notFound("Session");

  return NextResponse.json({ ok: true });
}
