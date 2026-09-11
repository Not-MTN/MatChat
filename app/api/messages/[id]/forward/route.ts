import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { forwardMessage } from "@/lib/queries";
import { badRequest, forbidden, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { forwardMessageSchema } from "@/lib/validation";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/messages/[id]/forward — copy a message into other chats.
 *
 * Both halves of the authorization live in forwardMessage: the caller must be a
 * participant of the SOURCE chat (otherwise a guessed message id would let them
 * copy a stranger's message into their own chat and read it) and must be
 * allowed to post into every TARGET. Nothing is written unless all targets
 * pass, so a forward either lands everywhere or nowhere.
 *
 * Counted against the normal message-send budget, since it creates messages.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const resolved = await params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid message id");

  const limited = await enforceLimit(db, "messageSend", `user:${user.id}`);
  if (limited) return limited;

  const body = await readBody(req, forwardMessageSchema);
  if (!body.ok) return body.response;

  const result = await forwardMessage(db, parsed.data, user.id, body.data.chatIds);

  if (!result.ok) {
    // "Not found" for a message the caller cannot read: confirming that an id
    // exists but belongs to someone else's chat is itself a disclosure.
    if (result.reason === "source-not-found" || result.reason === "source-forbidden") {
      return notFound("Message");
    }
    if (result.reason === "source-timed") {
      return NextResponse.json({ error: "Timed media can't be forwarded" }, { status: 403 });
    }
    if (result.reason === "source-secret") {
      return NextResponse.json({ error: "Secret messages can't be forwarded" }, { status: 403 });
    }
    return forbidden();
  }

  for (const d of result.delivered) await notifyChat(db, d.chatId, "message");

  return NextResponse.json(
    { forwarded: result.delivered.map((d) => ({ chatId: d.chatId, message: d.message })) },
    { status: 201 }
  );
}
