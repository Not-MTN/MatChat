import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { recordLoginEvent } from "@/lib/queries";
import { badRequest, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/security/login-events — record that this session was just created.
 * Called by the client right after a successful sign-in / sign-up. The device
 * info (IP + user agent) is taken from the request headers, never from the body.
 * `method` (password | register) is optional and clamped to a fixed set.
 */
const methodSchema = z.object({
  method: z.enum(["password", "register"]).optional(),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  let method = "password";
  try {
    const parsed = methodSchema.safeParse(await req.json());
    if (parsed.success && parsed.data.method) method = parsed.data.method;
    else if (!parsed.success) return badRequest("Invalid request");
  } catch {
    // No body — fine, default to "password".
  }

  const ipAddress =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    null;
  const userAgent = req.headers.get("user-agent") ?? null;

  await recordLoginEvent(db, user.id, method, ipAddress, userAgent);
  return NextResponse.json({ ok: true });
}
