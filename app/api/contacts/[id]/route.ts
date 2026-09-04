import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { removeContact, updateContact } from "@/lib/queries";
import { updateContactSchema } from "@/lib/validation";
import { badRequest, notFound, readBody, requireUser, unauthorized } from "@/lib/api";

/** DELETE /api/contacts/[id] — remove a person from your saved contacts. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const removed = await removeContact(db, user.id, id);
  if (!removed) return notFound("Contact");

  return NextResponse.json({ removed: true, userId: id });
}

/**
 * PATCH /api/contacts/[id] — set a private nickname/note for a saved contact.
 * Both fields are optional; only the ones supplied are updated. This is purely
 * local to the owner and never shared with the contact.
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return badRequest("Invalid contact id");

  const body = await readBody(req, updateContactSchema);
  if (!body.ok) return body.response;

  const fields: { nickname?: string | null; note?: string | null } = {};
  if (body.data.nickname !== undefined) fields.nickname = body.data.nickname;
  if (body.data.note !== undefined) fields.note = body.data.note;

  const outcome = await updateContact(db, user.id, parsed.data, fields);
  if (outcome === "not-found") return notFound("Contact");
  return NextResponse.json({ ok: true, userId: id });
}
