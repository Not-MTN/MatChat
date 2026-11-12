import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/** Contact sync is not implemented and existing contacts have no sync provenance. */
export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: contactOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "contactOp", `user:${user.id}`);
  if (limited) return limited;
  // There is no way to distinguish imported contacts from manually saved ones.
  // Never treat "delete synced" as permission to delete the entire address book.
  return NextResponse.json({ error: "Contact sync is not available" }, { status: 501 });
}
