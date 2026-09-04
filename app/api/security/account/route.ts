import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { deleteUserAccount } from "@/lib/queries";
import { deleteAccountSchema } from "@/lib/validation";
import { badRequest, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/security/account — permanently delete the signed-in account. The
 * body must confirm by echoing the account's email. Irreversible.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, deleteAccountSchema);
  if (!parsed.ok) return parsed.response;

  if (parsed.data.confirmation.toLowerCase() !== user.email.toLowerCase()) {
    return badRequest("Confirmation doesn't match your email");
  }

  await deleteUserAccount(db, user.id);
  return NextResponse.json({ ok: true });
}
