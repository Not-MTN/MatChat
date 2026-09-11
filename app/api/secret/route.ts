import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { canInteractWithUser, createSecretChat, findSecretChat, userExists } from "@/lib/queries";
import { secretChatCreateSchema } from "@/lib/validation";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";

/**
 * POST /api/secret — start (or resume) an end-to-end encrypted chat with someone.
 *
 * Idempotent like the DM endpoint: one secret chat per pair, returned rather
 * than duplicated. The key exchange is client-driven — this route only creates
 * the room and its membership; each side publishes a public key to
 * /api/secret/[chatId]/key and derives the shared key on its own device.
 *
 * Blocking applies exactly as it does to direct chats: a blocked pair cannot
 * open a new line of contact, in either direction.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "chatCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, secretChatCreateSchema);
  if (!parsed.ok) return parsed.response;

  const { userId: targetUserId } = parsed.data;
  if (targetUserId === user.id) return badRequest("A secret chat needs two people");

  if (!(await userExists(db, targetUserId))) return notFound("User");

  const interaction = await canInteractWithUser(db, user.id, targetUserId);
  if (interaction === "blocked") {
    return NextResponse.json(
      { error: "You have blocked this person. Unblock them to start a secret chat." },
      { status: 403 }
    );
  }
  if (interaction === "blocked-by") {
    return NextResponse.json({ error: "You can't start a secret chat with this person." }, { status: 403 });
  }

  const existing = await findSecretChat(db, user.id, targetUserId);
  if (existing) return NextResponse.json({ id: existing, existed: true });

  const id = await createSecretChat(db, user.id, targetUserId);
  return NextResponse.json({ id, existed: false }, { status: 201 });
}
