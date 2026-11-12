/** Reporting data layer. A report grants an operator access to its target only,
 * never to the rest of a conversation. All access to this module's admin reads
 * and writes is gated by a fresh platform-role check in the route. */
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { chatParticipants, chats, messages, reports, users } from "@/db/schema";
import { SECRET_CHAT_TYPE } from "@/lib/constants";
import type { z } from "zod";
import type { createReportSchema } from "@/lib/validation";

type ReportInput = z.infer<typeof createReportSchema>;

/** The reporter must be able to see the target; foreign private chat/message
 * IDs must not be accepted as a way to make staff inspect private material. */
export async function fileReport(db: Db, reporterId: string, input: ReportInput): Promise<boolean> {
  if (input.targetType === "user") {
    if (input.targetId === reporterId) return false;
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.targetId)).limit(1);
    if (!target) return false;
  } else if (input.targetType === "chat") {
    const [target] = await db.select({ id: chats.id }).from(chats)
      .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, chats.id), eq(chatParticipants.userId, reporterId)))
      .where(eq(chats.id, input.targetId)).limit(1);
    if (!target) return false;
  } else {
    const [target] = await db.select({ id: messages.id }).from(messages)
      .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, reporterId)))
      .where(and(eq(messages.id, input.targetId), sql`${messages.deletedAt} IS NULL`, sql`${messages.timedSeconds} IS NULL`)).limit(1);
    if (!target) return false;
  }
  await db.insert(reports).values({
    reporterId, targetType: input.targetType, targetId: input.targetId,
    reason: input.reason, details: input.details || null,
  }).onConflictDoUpdate({
    target: [reports.targetType, reports.targetId, reports.reporterId],
    targetWhere: sql`${reports.status} = 'open'`,
    set: { reason: input.reason, details: input.details || null },
  });
  return true;
}

function shape(row: { id: string; targetType: string; targetId: string; reason: string; details: string | null; status: string; createdAt: Date; reporterId: string | null; username: string | null; name: string | null }) {
  return { id: row.id, targetType: row.targetType, targetId: row.targetId, reason: row.reason,
    details: row.details, status: row.status, createdAt: row.createdAt.toISOString(),
    reporter: row.reporterId ? { id: row.reporterId, label: row.name || row.username || "Deleted user" } : null };
}
const selection = { id: reports.id, targetType: reports.targetType, targetId: reports.targetId,
  reason: reports.reason, details: reports.details, status: reports.status, createdAt: reports.createdAt,
  reporterId: reports.reporterId, username: users.username, name: users.name };

export async function listReports(db: Db, status: "open" | "dismissed" | "actioned", limit: number, offset = 0) {
  const [rows, count] = await Promise.all([
    db.select(selection).from(reports).leftJoin(users, eq(users.id, reports.reporterId))
      .where(eq(reports.status, status)).orderBy(desc(reports.createdAt), desc(reports.id)).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(reports).where(eq(reports.status, "open")),
  ]);
  return { reports: rows.map(shape), openCount: Number(count[0]?.count ?? 0) };
}

export async function reportDetail(db: Db, id: string) {
  const [row] = await db.select(selection).from(reports).leftJoin(users, eq(users.id, reports.reporterId))
    .where(eq(reports.id, id)).limit(1);
  if (!row) return null;
  let target: Record<string, unknown> = { kind: row.targetType, exists: false };
  if (row.targetType === "message") {
    const [message] = await db.select({ content: messages.content, deletedAt: messages.deletedAt,
      senderId: messages.senderId, chatType: chats.type, timedSeconds: messages.timedSeconds }).from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId)).where(eq(messages.id, row.targetId)).limit(1);
    const [sender] = message?.senderId ? await db.select({ accountStatus: users.accountStatus }).from(users).where(eq(users.id, message.senderId)).limit(1) : [];
    if (message) target = { kind: "message", exists: true, senderId: message.senderId, accountStatus: sender?.accountStatus ?? null,
      content: message.deletedAt ? "(deleted by its author)" : message.timedSeconds ? "(timed message — content unavailable)" : message.chatType === SECRET_CHAT_TYPE
        ? "(encrypted message — content unavailable to the server)" : message.content || "(no text — media or sticker)" };
  } else if (row.targetType === "user") {
    const [user] = await db.select({ id: users.id, username: users.username, name: users.name,
      displayName: users.displayName, accountStatus: users.accountStatus })
      .from(users).where(eq(users.id, row.targetId)).limit(1);
    if (user) target = { kind: "user", exists: true, ...user };
  } else if (row.targetType === "chat") {
    const [chat] = await db.select({ id: chats.id, name: chats.name, type: chats.type })
      .from(chats).where(eq(chats.id, row.targetId)).limit(1);
    if (chat) target = { kind: "chat", exists: true, ...chat };
  }
  const report = shape(row);
  return { report: { ...report, reporterLabel: report.reporter?.label ?? null }, target };
}

/** Conditional write makes simultaneous dispositions single-winner. */
export async function resolveReport(db: Db, id: string, actorId: string, status: "dismissed" | "actioned") {
  const changed = await db.update(reports).set({ status, resolvedBy: actorId, resolvedAt: new Date() })
    .where(and(eq(reports.id, id), eq(reports.status, "open"))).returning({ id: reports.id });
  return changed.length === 1;
}
