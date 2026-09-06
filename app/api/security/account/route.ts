import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { deleteUserAccount } from "@/lib/queries";
import { deleteAccountSchema } from "@/lib/validation";
import { badRequest, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";

/**
 * POST /api/security/account — permanently delete the signed-in account.
 *
 * Deleting an account is irreversible and a prime target for whoever holds a
 * stolen session cookie. Beyond echoing the account's email, the client must
 * re-type the current password; we re-verify it here against the stored hash
 * via Better Auth's server-scoped verifyPassword (checks the *session user's*
 * password against the DB without minting a new session). Only then is the
 * account removed.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // Irreversible and password-verified: throttle it like a credential endpoint.
  const limited = await enforceLimit(db, "accountDelete", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, deleteAccountSchema);
  if (!parsed.ok) return parsed.response;

  const { confirmation, password } = parsed.data;
  if (confirmation.toLowerCase() !== user.email.toLowerCase()) {
    return badRequest("Confirmation doesn't match your email");
  }

  try {
    const res = await auth.api.verifyPassword({
      headers: req.headers,
      body: { password },
    });
    if (!res.status) return badRequest("Your password is incorrect");
  } catch (err) {
    return mapVerifyError(err);
  }

  await deleteUserAccount(db, user.id);
  return NextResponse.json({ ok: true });
}

function mapVerifyError(err: unknown): NextResponse {
  const e = err as { body?: { message?: string; code?: string }; message?: string };
  const message = e?.body?.message || e?.message || "";
  const lower = message.toLowerCase();
  if (lower.includes("invalid password") || lower.includes("incorrect")) {
    return badRequest("Your password is incorrect");
  }
  if (lower.includes("no password") || lower.includes("credential account")) {
    return badRequest("This account has no password; re-authentication unavailable");
  }
  return badRequest(message || "Could not verify your password");
}
