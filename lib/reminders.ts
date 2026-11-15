import { and, asc, eq, isNull, lte, ne } from "drizzle-orm";
import { chatParticipants, chats, messageReminders, messages, users } from "@/db/schema";
import type { Db } from "@/lib/db";
import { pushReminder } from "@/lib/push";

/** Only ids and timing are stored. Secret/timed messages are deliberately refused. */
export async function createReminder(db: Db, userId: string, messageId: string, remindAt: Date) {
  const [target] = await db.select({ chatId: messages.chatId }).from(messages)
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, userId)))
    .where(and(eq(messages.id, messageId), isNull(messages.deletedAt), isNull(messages.timedSeconds), ne(chats.type, "secret")))
    .limit(1);
  if (!target) return null;
  const [row] = await db.insert(messageReminders).values({ userId, messageId, chatId: target.chatId, remindAt }).returning();
  return row;
}

/** Current membership and message visibility are checked on every read. */
export async function listReminders(db: Db, userId: string) {
  return db.select({ id: messageReminders.id, chatId: messageReminders.chatId,
    messageId: messageReminders.messageId, remindAt: messageReminders.remindAt })
    .from(messageReminders)
    .innerJoin(messages, and(eq(messages.id, messageReminders.messageId), eq(messages.chatId, messageReminders.chatId)))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, userId)))
    .where(and(eq(messageReminders.userId, userId), isNull(messages.deletedAt), isNull(messages.timedSeconds), ne(chats.type, "secret")))
    .orderBy(asc(messageReminders.remindAt)).limit(200);
}

export async function deleteReminder(db: Db, userId: string, id: string) {
  const rows = await db.delete(messageReminders).where(and(eq(messageReminders.id, id), eq(messageReminders.userId, userId))).returning({ id: messageReminders.id });
  return rows.length > 0;
}

export async function hasDueReminders(db: Db) {
  const rows = await db.select({ id: messageReminders.id }).from(messageReminders)
    .where(and(isNull(messageReminders.notifiedAt), lte(messageReminders.remindAt, new Date()))).limit(1);
  return rows.length > 0;
}

/**
 * Claim-before-send makes push at-most-once even across worker crashes; an
 * interrupted or refused push may be missed, but the reminder stays in the
 * account's list. The job lease also serializes this work across instances.
 */
export async function sendDueReminders(db: Db) {
  const rows = await db.select().from(messageReminders)
    .where(and(isNull(messageReminders.notifiedAt), lte(messageReminders.remindAt, new Date())))
    .orderBy(asc(messageReminders.remindAt)).limit(25);
  let attempted = 0;
  for (const row of rows) {
    const claimed = await db.update(messageReminders).set({ notifiedAt: new Date() })
      .where(and(eq(messageReminders.id, row.id), isNull(messageReminders.notifiedAt))).returning({ id: messageReminders.id });
    if (!claimed.length) continue;
    const [eligible] = await db.select({ id: messages.id }).from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(users, and(eq(users.id, row.userId), eq(users.accountStatus, "active")))
      .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, row.userId)))
      .where(and(eq(messages.id, row.messageId), eq(messages.chatId, row.chatId), isNull(messages.deletedAt), isNull(messages.timedSeconds), ne(chats.type, "secret"))).limit(1);
    if (!eligible) continue;
    await pushReminder(db, row.userId, row.chatId, row.messageId, row.id);
    attempted++;
  }
  return { reminders: attempted };
}
