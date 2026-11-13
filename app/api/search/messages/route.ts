import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { searchMessages } from "@/lib/queries";
import { enforceLimit } from "@/lib/rate-limit";
import { readQuery, requireUnlockedUser } from "@/lib/api";
import { searchMessagesQuerySchema } from "@/lib/validation";

/**
 * GET /api/search/messages?q=…&chatId=… — search message text across the
 * caller's chats, or inside one of them.
 *
 * Scope is enforced in SQL: searchMessages joins through chat_participants for
 * the SERVER-derived viewer id, so only chats the caller actually belongs to can
 * contribute a hit.
 *
 * `chatId` is the in-chat search box. It used to be absent on principle — a
 * parameter is something a caller can forge — but it is safe here for a reason
 * worth stating rather than assuming: it is an additional `where` on top of that
 * same membership join, not a replacement for it, so a chat the caller is not in
 * yields zero rows. A filter that can only narrow cannot widen the scope, and
 * "the search box in this chat searches this chat" is not something a client-side
 * post-filter should be trusted to do.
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

  const { q, limit, chatId, from, has, after, before, filenames } = parsed.data;
  const hits = await searchMessages(db, user.id, q, limit, { chatId, from, has, after, before, filenames: filenames === "1" });

  return NextResponse.json(hits);
}
