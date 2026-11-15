import { and, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { chatParticipants, chats, messages, users } from "@/db/schema";
import type { Db } from "@/lib/db";
import { containsPattern } from "@/lib/like";
import { mentionedUsernames } from "@/lib/message-entities";
import { listMyGames } from "@/lib/games/queries";

/** How far back the feed looks, and how many rows one read may return. */
export const ACTIVITY_WINDOW_DAYS = 30;
const ACTIVITY_SCAN_LIMIT = 200;

/**
 * Recent, bounded activity, computed only for chats the viewer currently belongs to.
 *
 * Two kinds of row qualify: a reply to something the viewer wrote, and a message
 * that @-mentions them. The SQL filter is the cheap pre-selection (it can use the
 * messages index and stops at `ACTIVITY_SCAN_LIMIT` rows); the authoritative test
 * is the parse below, so a wildcard in a username cannot turn "maybe a mention"
 * into a mention.
 */
export async function recentActivity(db: Db, userId: string, username: string) {
  const parent = alias(messages, "activity_reply_parent");
  // The pattern is built through the shared escaper: a username may legitimately
  // contain `_`, and an unescaped one would match somebody else's name.
  const mentionPattern = containsPattern(`@${username}`);
  const messagesQuery = db.select({ id: messages.id, chatId: messages.chatId, content: messages.content,
    createdAt: messages.createdAt, senderName: users.name, senderDisplayName: users.displayName,
    senderUsername: users.username, replySenderId: parent.senderId })
    .from(messages).innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, chats.id), eq(chatParticipants.userId, userId)))
    .innerJoin(users, eq(users.id, messages.senderId))
    .leftJoin(parent, and(eq(parent.id, messages.replyToId), eq(parent.chatId, messages.chatId)))
    .where(and(ne(messages.senderId, userId), ne(chats.type, "secret"), isNull(messages.deletedAt), isNull(messages.timedSeconds),
      gt(messages.createdAt, new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 86400_000)),
      or(eq(parent.senderId, userId), sql`${messages.content} ilike ${mentionPattern}`)))
    .orderBy(desc(messages.createdAt)).limit(ACTIVITY_SCAN_LIMIT);
  // The two halves are independent reads, so they go out together: the feed is
  // one request on a screen that is opened to be glanced at.
  const [rows, games] = await Promise.all([
    messagesQuery,
    listMyGames(db, userId).then((mine) => mine
      .filter((game) => game.status === "active" && game.yourTurn)
      .map((game) => ({ id: game.id, chatId: game.chatId, kind: game.kind, updatedAt: game.updatedAt }))),
  ]);
  const messagesOut = rows.flatMap((row) => {
    const mention = mentionedUsernames(row.content).some((u) => u.toLowerCase() === username.toLowerCase());
    const reply = row.replySenderId === userId;
    if (!mention && !reply) return [];
    return [{ id: row.id, chatId: row.chatId, createdAt: row.createdAt,
      sender: row.senderDisplayName || row.senderName || row.senderUsername, mention, reply }];
  });
  return { messages: messagesOut, games };
}
