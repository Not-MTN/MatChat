import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  canEditMessage,
  deleteMessage,
  editMessage,
  getMessage,
  isParticipant,
} from "@/lib/queries";
import { editMessageSchema, messageIdParamSchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * PATCH /api/messages/:id — edit your own message.
 *
 * Authorization is deliberately layered, because "it's my message" is not the
 * only rule that matters:
 *   • the caller must be signed in                       → 401
 *   • the message must exist and not be deleted          → 404
 *   • the caller must be its author                      → 403
 *   • the edit window must not have closed               → 403
 *
 * Distinguishing "not yours" from "too late" matters: the second is a rule the
 * user can understand and plan around, and collapsing both into one message
 * makes the UI unable to explain itself.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsedParams = messageIdParamSchema.safeParse(await params);
  if (!parsedParams.success) return badRequest("Invalid message id");
  const { id } = parsedParams.data;

  const parsed = await readBody(req, editMessageSchema);
  if (!parsed.ok) return parsed.response;

  const permission = await canEditMessage(db, id, user.id);
  if (!permission.ok) {
    if (permission.reason === "not_found") return notFound("Message");
    if (permission.reason === "expired") {
      return NextResponse.json(
        { error: "This message is too old to edit" },
        { status: 403 }
      );
    }
    return forbidden();
  }

  const updated = await editMessage(db, id, parsed.data.content);
  if (!updated) return notFound("Message");

  return NextResponse.json(updated);
}

/**
 * DELETE /api/messages/:id — delete your own message.
 *
 * A soft delete: the row survives with its content cleared so replies quoting
 * it still resolve and the polling cursor keeps its continuity. Returns the
 * tombstone so the client can render it without a refetch.
 *
 * Unlike editing there is no time limit — you can always retract something you
 * said — but the author check still applies.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsedParams = messageIdParamSchema.safeParse(await params);
  if (!parsedParams.success) return badRequest("Invalid message id");
  const { id } = parsedParams.data;

  const message = await getMessage(db, id);
  if (!message || message.deletedAt) return notFound("Message");

  // Re-check membership too: authorship alone would let someone who had been
  // removed from a conversation keep mutating it.
  if (!(await isParticipant(db, message.chatId, user.id))) return forbidden();
  if (message.senderId !== user.id) return forbidden();

  const tombstone = await deleteMessage(db, id);
  if (!tombstone) return notFound("Message");

  return NextResponse.json(tombstone);
}
