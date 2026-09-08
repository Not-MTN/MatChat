import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  canInteractWithUser,
  createDirectChat,
  findDirectChat,
  listChatsForUser,
  userExists,
} from "@/lib/queries";
import { createChatSchema } from "@/lib/validation";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/chats — the caller's conversations, most recently active first.
 *
 * Returns direct chats with their counterpart resolved (see listChatsForUser);
 * the previous version returned only chats.name, which is null for DMs, so every
 * conversation rendered as "Direct chat".
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const chatsForUser = await listChatsForUser(db, user.id);
  return NextResponse.json(chatsForUser);
}

/**
 * POST /api/chats — find or create a direct chat with another user.
 *
 * Idempotent: an existing DM is returned rather than duplicated. The lookup used
 * to scan every direct chat on the platform with one query per chat; it is now a
 * single query (lib/queries.ts findDirectChat).
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: chatCreate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createChatSchema);
  if (!parsed.ok) return parsed.response;

  const { userId: targetUserId } = parsed.data;
  if (targetUserId === user.id) return badRequest("Cannot start a chat with yourself");

  // Without this the participant insert fails on the users FK and surfaces as a
  // 500 instead of a meaningful 404.
  if (!(await userExists(db, targetUserId))) return notFound("User");

  // Blocking must stop a new line of contact from being opened at all — in
  // either direction. Checked server-side because the client can call this
  // endpoint directly with any user id.
  const interaction = await canInteractWithUser(db, user.id, targetUserId);
  if (interaction === "blocked") {
    return NextResponse.json(
      { error: "You have blocked this person. Unblock them to start a chat." },
      { status: 403 }
    );
  }
  if (interaction === "blocked-by") {
    return NextResponse.json({ error: "You can't start a chat with this person." }, { status: 403 });
  }

  const existing = await findDirectChat(db, user.id, targetUserId);
  if (existing) return NextResponse.json({ id: existing, existed: true });

  const id = await createDirectChat(db, user.id, targetUserId);
  return NextResponse.json({ id, existed: false }, { status: 201 });
}
