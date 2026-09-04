import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { removeContact } from "@/lib/queries";
import { notFound, requireUser, unauthorized } from "@/lib/api";

/**
 * DELETE /api/contacts/[id] — remove a person from your saved contacts.
 *
 * Removing them only clears your address-book bookmark; it does not revoke any
 * chat membership and never affects the privacy "my contacts" rule.
 */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const removed = await removeContact(db, user.id, id);
  if (!removed) return notFound("Contact");

  return NextResponse.json({ removed: true, userId: id });
}
