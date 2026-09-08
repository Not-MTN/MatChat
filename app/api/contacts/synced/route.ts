import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { deleteAllContacts } from "@/lib/queries";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/** DELETE /api/contacts/synced — wipe the viewer's saved contacts. */
export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: contactOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "contactOp", `user:${user.id}`);
  if (limited) return limited;
  const removed = await deleteAllContacts(db, user.id);
  return NextResponse.json({ removed });
}
