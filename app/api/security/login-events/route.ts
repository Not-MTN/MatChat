import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { recordLoginEvent } from "@/lib/queries";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/security/login-events — record that this session was just created.
 * Called by the client right after a successful sign-in / sign-up. The device
 * info (IP + user agent) is taken from the request headers, never from the body.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const ipAddress =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    null;
  const userAgent = req.headers.get("user-agent") ?? null;

  await recordLoginEvent(db, user.id, "password", ipAddress, userAgent);
  return NextResponse.json({ ok: true });
}
