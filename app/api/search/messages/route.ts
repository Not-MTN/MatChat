import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { searchMessages } from "@/lib/queries";
import { enforceLimit } from "@/lib/rate-limit";
import { readQuery, requireUnlockedUser } from "@/lib/api";
import { searchMessagesQuerySchema } from "@/lib/validation";

/**
 * GET /api/search/messages?q=… — search message text across the caller's chats.
 *
 * Scope is enforced in SQL: searchMessages joins through chat_participants for
 * the SERVER-derived viewer id, so only chats the caller actually belongs to can
 * contribute a hit. There is deliberately no chatId parameter — nothing for a
 * caller to forge, and no post-filter in JS that a future edit could drop.
 *
 * Lenient about a short query (returns an empty list rather than a 400) because
 * the client searches as you type; the same convention as /api/users/search.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // Search is comparatively expensive (a pattern match over the caller's whole
  // history), so it gets the same per-user ceiling as user search.
  const limited = await enforceLimit(db, "userSearch", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, searchMessagesQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { q, limit, from, has, after, before } = parsed.data;
  const hits = await searchMessages(db, user.id, q, limit, { from, has, after, before });

  return NextResponse.json(hits);
}
