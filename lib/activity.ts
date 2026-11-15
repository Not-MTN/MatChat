import { and, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { chatParticipants, chats, messages, users } from "@/db/schema";
import type { Db } from "@/lib/db";
import { mentionedUsernames } from "@/lib/message-entities";
import { listMyGames } from "@/lib/games/queries";

/** Recent, bounded activity, computed only for chats the viewer currently belongs to. */
export async function recentActivity(db: Db, userId: string, username: string) {
  const parent = alias(messages, "activity_reply_parent");
  const rows = await db.select({ id: messages.id, chatId: messages.chatId, content: messages.content,
    createdAt: messages.createdAt, senderName: users.name, senderDisplayName: users.displayName,
    senderUsername: users.username, replySenderId: parent.senderId })
    .from(messages).innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, chats.id), eq(chatParticipants.userId, userId)))
    .innerJoin(users, eq(users.id, messages.senderId))
    .leftJoin(parent, and(eq(parent.id, messages.replyToId), eq(parent.chatId, messages.chatId)))
    .where(and(ne(messages.senderId, userId), ne(chats.type, "secret"), isNull(messages.deletedAt), isNull(messages.timedSeconds),
      gt(messages.createdAt, new Date(Date.now() - 30 * 86400_000)),
      or(eq(parent.senderId, userId), sql`${messages.content} ilike ${`%@${username}%`}`)))
    .orderBy(desc(messages.createdAt)).limit(200);
  const messagesOut = rows.flatMap((row) => {
    const mention = mentionedUsernames(row.content).some((u) => u.toLowerCase() === username.toLowerCase());
    const reply = row.replySenderId === userId;
    if (!mention && !reply) return [];
    return [{ id: row.id, chatId: row.chatId, createdAt: row.createdAt,
      sender: row.senderDisplayName || row.senderName || row.senderUsername, mention, reply }];
  });
  const games = (await listMyGames(db, userId)).filter((game) => game.status === "active" && game.yourTurn)
    .map((game) => ({ id: game.id, chatId: game.chatId, kind: game.kind, updatedAt: game.updatedAt }));
  return { messages: messagesOut, games };
}
