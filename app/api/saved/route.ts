import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSavedChat } from "@/lib/queries";
import { enforceLimit } from "@/lib/rate-limit";
import { requireUnlockedUser } from "@/lib/api";

/**
 * POST /api/saved — find or create the caller's Saved Messages chat.
 *
 * Saved Messages is the one-participant chat a user keeps for themselves
 * (notes, links, forwarded media). Creation is lazy and idempotent: the first
 * time the row is touched it is created, and every later call returns the same
 * chat. There is no body — the caller's identity comes from the session, and
 * the chat belongs to them alone.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: chatCreate. Creation is at-most-once per user in
  // practice, so the ceiling is about spamming the write path, not about a
  // user creating many saved chats (the partial unique index forbids that).
  const limited = await enforceLimit(db, "chatCreate", `user:${user.id}`);
  if (limited) return limited;

  const { id, existed } = await ensureSavedChat(db, user.id);
  return NextResponse.json({ id, existed }, { status: existed ? 200 : 201 });
}
