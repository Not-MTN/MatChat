import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { addContact, importContacts, listContacts } from "@/lib/queries";
import { addContactSchema, importContactsSchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/contacts — your saved contacts (your address book on MatChat).
 *
 * A saved contact is a real MatChat account you bookmarked. It is NOT the same
 * as the privacy "my contacts" rule (who you've shared a chat with) — saving or
 * removing someone here never changes their ability to see your last-seen, which
 * is derived purely from shared chats. Presence in the returned rows is still
 * gated by each contact's own privacy settings.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const contacts = await listContacts(db, user.id);
  return NextResponse.json(contacts);
}

/** Both write shapes share one POST so the client has a single add/import URL. */
const contactsWriteSchema = z.union([addContactSchema, importContactsSchema]);

/**
 * POST /api/contacts — add a single user (body: { userId }) or import an
 * address book (body: { people: [{ email?, username? }] }).
 *
 * Only existing, active MatChat accounts can be saved. Non-account entries from
 * an import are counted in the response, never stored.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: contactOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "contactOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, contactsWriteSchema);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;

  if ("userId" in body) {
    // audit: allow client-supplied-identity — the target contact, not the actor: addContact takes user.id (session) as the owner
    const outcome = await addContact(db, user.id, body.userId);
    switch (outcome) {
      case "added":
        // audit: allow client-supplied-identity — body.userId is the person being ADDED; the actor is `user.id` from the session above
        return NextResponse.json({ added: true, exists: false, userId: body.userId }, { status: 201 });
      case "exists":
        // audit: allow client-supplied-identity — echoed back so the client can match its own optimistic row to the result
        return NextResponse.json({ added: false, exists: true, userId: body.userId });
      case "self":
        return badRequest("You can't add yourself to your contacts");
      case "not-found":
        return notFound("User");
      case "blocked":
        // Same wording either direction: revealing which side blocked whom
        // would leak the other person's action.
        return forbidden();
    }
  }

  // Import path.
  const result = await importContacts(db, user.id, body.people);
  return NextResponse.json(result);
}
