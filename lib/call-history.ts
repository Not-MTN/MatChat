import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { chatParticipants, chats, directCallHistory, users, voiceRoomParticipants } from "@/db/schema";
import type { Db } from "@/lib/db";
import { listIncomingCalls, VOICE_ROOM_TTL_MS } from "@/lib/voice-rooms";

/** Ring records only when the same authenticated inbox would accept the call. */
export async function recordDirectRing(db: Db, signalId: number, recipientId: string) {
  const call = (await listIncomingCalls(db, recipientId)).find((item) => item.id === signalId);
  if (!call) return;
  await db.insert(directCallHistory).values({ chatId: call.chatId, callerId: call.senderId,
    recipientId, signalId, withVideo: call.withVideo, startedAt: call.createdAt }).onConflictDoNothing();
}

/** A room join is recorded as answered, not as proof that WebRTC audio worked. */
export async function recordDirectAnswer(db: Db, chatId: string, recipientId: string) {
  const sender = alias(voiceRoomParticipants, "history_caller_presence");
  const [recent] = await db.select({ id: directCallHistory.id }).from(directCallHistory)
    .innerJoin(sender, and(eq(sender.chatId, directCallHistory.chatId), eq(sender.userId, directCallHistory.callerId), gt(sender.heartbeatAt, new Date(Date.now() - VOICE_ROOM_TTL_MS))))
    .where(and(eq(directCallHistory.chatId, chatId), eq(directCallHistory.recipientId, recipientId),
      isNull(directCallHistory.answeredAt), isNull(directCallHistory.declinedAt), isNull(directCallHistory.endedAt),
      gt(directCallHistory.startedAt, new Date(Date.now() - 40_000))))
    .orderBy(desc(directCallHistory.startedAt)).limit(1);
  if (recent) await db.update(directCallHistory).set({ answeredAt: new Date() })
    .where(and(eq(directCallHistory.id, recent.id), isNull(directCallHistory.endedAt), isNull(directCallHistory.declinedAt), isNull(directCallHistory.answeredAt)));
}

export async function recordDirectDecline(db: Db, chatId: string, recipientId: string, callerId: string) {
  await db.update(directCallHistory).set({ declinedAt: new Date(), endedAt: new Date() })
    .where(and(eq(directCallHistory.chatId, chatId), eq(directCallHistory.recipientId, recipientId), eq(directCallHistory.callerId, callerId),
      isNull(directCallHistory.endedAt), isNull(directCallHistory.answeredAt), gt(directCallHistory.startedAt, new Date(Date.now() - 40_000))));
}

export async function recordDirectLeave(db: Db, chatId: string, userId: string) {
  await db.update(directCallHistory).set({ endedAt: new Date() })
    .where(and(eq(directCallHistory.chatId, chatId), or(eq(directCallHistory.callerId, userId), eq(directCallHistory.recipientId, userId)),
      isNull(directCallHistory.endedAt), gt(directCallHistory.startedAt, new Date(Date.now() - 24 * 3600_000))));
}

/** Both caller and recipient must still be members of this direct chat to read it. */
export async function listCallHistory(db: Db, userId: string, chatId?: string) {
  const caller = alias(users, "history_caller");
  const recipient = alias(users, "history_recipient");
  return db.select({ id: directCallHistory.id, chatId: directCallHistory.chatId, callerId: directCallHistory.callerId,
    recipientId: directCallHistory.recipientId, withVideo: directCallHistory.withVideo, startedAt: directCallHistory.startedAt,
    answeredAt: directCallHistory.answeredAt, declinedAt: directCallHistory.declinedAt, endedAt: directCallHistory.endedAt,
    callerName: caller.name, callerDisplayName: caller.displayName, callerUsername: caller.username,
    recipientName: recipient.name, recipientDisplayName: recipient.displayName, recipientUsername: recipient.username })
    .from(directCallHistory).innerJoin(chats, and(eq(chats.id, directCallHistory.chatId), eq(chats.type, "direct")))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, chats.id), eq(chatParticipants.userId, userId)))
    .innerJoin(caller, eq(caller.id, directCallHistory.callerId)).innerJoin(recipient, eq(recipient.id, directCallHistory.recipientId))
    .where(and(or(eq(directCallHistory.callerId, userId), eq(directCallHistory.recipientId, userId)), chatId ? eq(chats.id, chatId) : undefined))
    .orderBy(desc(directCallHistory.startedAt)).limit(100);
}
