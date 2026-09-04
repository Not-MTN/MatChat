import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { badRequest, readBody, requireUser, unauthorized } from "@/lib/api";
import { changePasswordSchema } from "@/lib/validation";

/**
 * POST /api/security/password — change the signed-in user's password.
 *
 * Requires the current password to be correct. Delegates to Better Auth's
 * changePassword endpoint (which re-validates the session against the database,
 * bypassing the signed cookie cache) so hashing and account updates stay on
 * battle-tested code. The current session stays signed in.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, changePasswordSchema);
  if (!parsed.ok) return parsed.response;
  const { currentPassword, newPassword } = parsed.data;

  try {
    await auth.api.changePassword({
      headers: req.headers,
      body: { currentPassword, newPassword },
    });
  } catch (err) {
    return mapChangePasswordError(err);
  }

  return NextResponse.json({ ok: true });
}

function mapChangePasswordError(err: unknown): NextResponse {
  const e = err as {
    message?: string;
    body?: { message?: string; code?: string };
  };
  const message = e?.body?.message || e?.message || "Could not change your password";
  const lower = message.toLowerCase();

  if (lower.includes("invalid password") || lower.includes("incorrect")) {
    return badRequest("Your current password is incorrect.");
  }
  if (lower.includes("too short")) {
    return badRequest("Your new password is too short.");
  }
  if (lower.includes("too long")) {
    return badRequest("Your new password is too long.");
  }
  if (lower.includes("credential account") || lower.includes("no password")) {
    return badRequest("This account has no password set to change.");
  }
  return badRequest(message);
}
