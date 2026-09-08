import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { removeContact, updateContact } from "@/lib/queries";
import { updateContactSchema } from "@/lib/validation";
import { badRequest, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/** DELETE /api/contacts/[id] — remove a person from your saved contacts. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: contactOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "contactOp", `user:${user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  // id is a user uuid (contacts.contact_user_id); validate before it reaches a
  // Postgres uuid cast, or a malformed id is a 500 rather than a 400.
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return badRequest("Invalid contact id");

  const removed = await removeContact(db, user.id, parsed.data);
  if (!removed) return notFound("Contact");

  return NextResponse.json({ removed: true, userId: parsed.data });
}

/**
 * PATCH /api/contacts/[id] — set a private nickname/note for a saved contact.
 * Both fields are optional; only the ones supplied are updated. This is purely
 * local to the owner and never shared with the contact.
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: contactOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "contactOp", `user:${user.id}`);
  if (limited) return limited;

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
