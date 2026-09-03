import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createDirectChat, findDirectChat, listChatsForUser, userExists } from "@/lib/queries";
import { createChatSchema } from "@/lib/validation";
import { badRequest, notFound, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/chats — the caller's conversations, most recently active first.
 *
 * Returns direct chats with their counterpart resolved (see listChatsForUser);
 * the previous version returned only chats.name, which is null for DMs, so every
 * conversation rendered as "Direct chat".
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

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
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, createChatSchema);
  if (!parsed.ok) return parsed.response;

  const { userId: targetUserId } = parsed.data;
  if (targetUserId === user.id) return badRequest("Cannot start a chat with yourself");

  // Without this the participant insert fails on the users FK and surfaces as a
  // 500 instead of a meaningful 404.
  if (!(await userExists(db, targetUserId))) return notFound("User");

  const existing = await findDirectChat(db, user.id, targetUserId);
  if (existing) return NextResponse.json({ id: existing, existed: true });

  const id = await createDirectChat(db, user.id, targetUserId);
  return NextResponse.json({ id, existed: false }, { status: 201 });
}
