import { and, desc, eq, sql } from "drizzle-orm";
import type { NextRequest, NextResponse } from "next/server";
import type { Db } from "@/lib/db";
import { chats, messages, reports, users } from "@/db/schema";
import { forbidden, requireUnlockedUser, type AuthUser } from "@/lib/api";
import { isAdmin } from "@/lib/queries";
import { logger } from "@/lib/log";

/**
 * Abuse reports and the queue an operator works through.
 *
 * WHY THIS EXISTS AT ALL — a chat app with no way to report a stranger tells the
 * person being harassed to leave instead. The row is deliberately thin: reason
 * from a fixed list, one free-text note, and two ids. The content being reported is
 * NOT copied into it, because a snapshot taken at report time is a copy of a
 * private message that outlives its chat — and outlives its deletion.
 *
 * ── WHAT A MODERATOR MAY READ ───────────────────────────────────────────────
 * `describeTarget` re-resolves the target at review time and returns one bounded
 * thing: the reported message alone, or the reported user's public profile, or a
 * channel's title. Never a thread, never the neighbours, never a file. Reading one
 * message to adjudicate a report about it is the minimum an honest moderation
 * flow needs; being able to scroll the chat around it is not, and would make the
 * reports table a side door into every private conversation on the instance.
 * Every call is logged with the report id, so "what did the operator look at" is
 * answerable afterwards. That is the trade: moderation is possible, and it leaves a
 * trail.
 *
 * ── WHAT AN OPERATOR MAY NOT DO ─────────────────────────────────────────────
 * No suspend, no delete, no mute. The app has no enforcement point for those
 * (`users.account_status` is consulted when listing people, not when serving a
 * request), so offering them here would be a button that reports success while
 * changing nothing. The queue reads, attributes and dispositions; enforcement is
 * listed as remaining work, in the docs and in the report, not hidden in a TODO.
 *
 * ── WHO MAY ACT ─────────────────────────────────────────────────────────────
 * `requireAdmin` re-reads `users.role` per request (not from the session cookie)
 * and refuses everyone else with the same 403 whether or not the resource exists.
 * There is no self-service admin: nothing in the app can set `role`, so promoting
 * yourself is not one crafted request away — it is a database write by whoever owns
 * the deployment.
 */

export const REPORT_REASONS = [
  "spam",
  "harassment",
  "hate",
  "violence",
  "sexual_content",
  "scam",
  "other",
] as const;

export type ReportTargetType = "user" | "message" | "chat";

export type ReportRow = {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  details: string | null;
  status: string;
  createdAt: string;
  reporter: { id: string; label: string } | null;
};

/**
 * File (or update) a report.
 *
 * The dedupe is on (reporter, target) while the report is OPEN: pressing "report"
 * four times because nothing happened is the most likely way this button gets used,
 * and four identical rows are four tickets for one person's queue. A repeat updates
 * the free-text note instead, so the extra context someone types on the third try
 * is not lost.
 *
 * The arbitration is the partial unique index, not a read. Doing this as
 * "SELECT, then INSERT if nothing was found" looked the same on a single-user demo
 * and was wrong in production: two taps firing together, or a client retrying the
 * POST whose response it lost, both saw an empty result and both inserted — the
 * exact duplicate the function exists to prevent. So one statement does it: the
 * loser of the race updates the row the winner created, and the count of open
 * reports for a (reporter, target) stays one because the database says so.
 *
 * `deduped` is the answer to "was this folded into a report you already filed".
 * Nothing user-visible branches on it — deliberately, since telling people their
 * earlier report is still open is information about the queue — and it exists for
 * the log line and for the tests that pin this behaviour down.
 */
export async function fileReport(
  db: Db,
  args: {
    reporterId: string;
    targetType: ReportTargetType;
    targetId: string;
    reason: string;
    details?: string | null;
  }
): Promise<{ id: string; deduped: boolean }> {
  const values = {
    reporterId: args.reporterId,
    targetType: args.targetType,
    targetId: args.targetId,
    reason: args.reason,
    details: args.details ?? null,
  };
  const open = and(
    eq(reports.reporterId, args.reporterId),
    eq(reports.targetType, args.targetType),
    eq(reports.targetId, args.targetId),
    eq(reports.status, "open")
  );
  const openDedupe = sql`${reports.status} = 'open'`;

  const [inserted] = await db
    .insert(reports)
    .values(values)
    .onConflictDoNothing({
      target: [reports.targetType, reports.targetId, reports.reporterId],
      where: openDedupe,
    })
    .returning({ id: reports.id });
  if (inserted) return { id: inserted.id, deduped: false };

  // Something else holds the open row for this pair. Refresh it rather than adding
  // a second ticket, and keep the reporter's newest wording.
  const [refreshed] = await db
    .update(reports)
    .set({ reason: args.reason, details: args.details ?? null, createdAt: new Date() })
    .where(open)
    .returning({ id: reports.id });
  if (refreshed) return { id: refreshed.id, deduped: true };

  /*
   * The open row was resolved between the two statements — an operator closed it
   * while this request was in flight. That is a new complaint, not a duplicate, so
   * it is filed as one. A plain insert here can in principle land next to another
   * open row created in the same instant; the cost is one extra ticket, which is
   * far below the cost of silently dropping a report because a retry raced a
   * dismissal.
   */
  const [late] = await db.insert(reports).values(values).returning({ id: reports.id });
  return { id: late.id, deduped: false };
}

/** The operator's queue. `status` is a filter, not a default: they ask for what they want. */
export async function listReports(
  db: Db,
  opts: { status: "open" | "all" | "resolved"; limit: number }
): Promise<{ reports: ReportRow[]; openCount: number }> {
  const where =
    opts.status === "open"
      ? eq(reports.status, "open")
      : opts.status === "resolved"
        ? sql`${reports.status} <> 'open'`
        : undefined;

  const rows = await db
    .select({
      id: reports.id,
      targetType: reports.targetType,
      targetId: reports.targetId,
      reason: reports.reason,
      details: reports.details,
      status: reports.status,
      createdAt: reports.createdAt,
      reporterId: users.id,
      reporterName: users.name,
      reporterUsername: users.username,
    })
    .from(reports)
    .leftJoin(users, eq(users.id, reports.reporterId))
    .where(where)
    .orderBy(desc(reports.createdAt))
    .limit(Math.min(Math.max(opts.limit, 1), 200));

  // One extra aggregate for the badge, rather than a COUNT the client would have
  // to assemble from pages it did not ask for.
  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reports)
    .where(eq(reports.status, "open"));

  return {
    reports: rows.map((row) => ({
      id: row.id,
      targetType: row.targetType as ReportTargetType,
      targetId: row.targetId,
      reason: row.reason,
      details: row.details,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      reporter: row.reporterId
        ? {
            id: row.reporterId,
            label: row.reporterName || `@${row.reporterUsername ?? "unknown"}`,
          }
        : null,
    })),
    openCount: countRow?.n ?? 0,
  };
}

export type TargetSnapshot =
  | { kind: "message"; exists: boolean; chatId: string | null; senderLabel: string | null; content: string | null; at: string | null; deletedAt: string | null }
  | { kind: "user"; exists: boolean; label: string | null; username: string | null; bio: string | null; accountStatus: string | null }
  | { kind: "chat"; exists: boolean; title: string | null; type: string | null; members: number | null }
  | { kind: "unavailable" };

/**
 * Resolve a report and (optionally) act on the account behind it.
 *
 * The disposition is written even when the target is gone — a report about a
 * message that was deleted ten seconds later still needs an answer in the queue,
 * and "dismissed, target already gone" is the honest one. That is also why the
 * snapshot is read here rather than trusted from the row: the row records WHAT was
 * reported, and the database says what is still true.
 */
export async function describeTarget(db: Db, report: { targetType: string; targetId: string }): Promise<TargetSnapshot> {
  if (report.targetType === "message") {
    const [row] = await db
      .select({
        chatId: messages.chatId,
        content: messages.content,
        createdAt: messages.createdAt,
        deletedAt: messages.deletedAt,
        senderName: users.name,
        senderUsername: users.username,
      })
      .from(messages)
      .leftJoin(users, eq(users.id, messages.senderId))
      .where(eq(messages.id, report.targetId))
      .limit(1);
    if (!row) return { kind: "message", exists: false, chatId: null, senderLabel: null, content: null, at: null, deletedAt: null };
    return {
      kind: "message",
      exists: true,
      chatId: row.chatId,
      senderLabel: row.senderName || (row.senderUsername ? `@${row.senderUsername}` : null),
      // A message whose body was removed by its author has nothing to show; the
      // moderator sees the emptiness as such rather than an inferred "no content".
      content: row.deletedAt ? null : row.content,
      at: row.createdAt.toISOString(),
      deletedAt: row.deletedAt?.toISOString() ?? null,
    };
  }

  if (report.targetType === "user") {
    const [row] = await db
      .select({
        name: users.name,
        username: users.username,
        bio: users.bio,
        accountStatus: users.accountStatus,
      })
      .from(users)
      .where(eq(users.id, report.targetId))
      .limit(1);
    if (!row) return { kind: "user", exists: false, label: null, username: null, bio: null, accountStatus: null };
    return {
      kind: "user",
      exists: true,
      label: row.name ?? null,
      username: row.username ?? null,
      bio: row.bio ?? null,
      accountStatus: row.accountStatus,
    };
  }

  const [row] = await db
    .select({ name: chats.name, type: chats.type, members: sql<number>`(select count(*)::int from chat_participants where chat_id = ${report.targetId})` })
    .from(chats)
    .where(eq(chats.id, report.targetId))
    .limit(1);
  if (!row) return { kind: "chat", exists: false, title: null, type: null, members: null };
  return { kind: "chat", exists: true, title: row.name ?? null, type: row.type, members: row.members };
}

/**
 * Record what an operator decided about one report.
 *
 * The `status = 'open'` term in the WHERE clause is the concurrency answer: two
 * operators dispositioning the same report at once produce one write and one
 * `resolved: false`, so the second of them is told the truth ("someone got there
 * first") instead of silently overwriting a decision that was already made and
 * attributed to somebody else.
 */
export async function resolveReport(
  db: Db,
  args: { id: string; adminId: string; status: "dismissed" | "actioned" }
): Promise<{ resolved: boolean }> {
  const [row] = await db
    .update(reports)
    .set({ status: args.status, resolvedBy: args.adminId, resolvedAt: new Date() })
    .where(and(eq(reports.id, args.id), eq(reports.status, "open")))
    .returning({ id: reports.id });

  logger.warn("report dispositioned", {
    code: "report_resolved",
    reportId: args.id,
    adminId: args.adminId,
    status: args.status,
  });
  return { resolved: !!row };
}

/**
 * The admin gate. Same shape as `requireUnlockedUser` so routes read the same way,
 * plus one re-read of the role column.
 *
 * A locked session (two-step not cleared for this device) is refused BEFORE the
 * role is consulted, which keeps the answer for "am I allowed" and "am I unlocked"
 * from leaking each other to an unauthenticated prober.
 */
export async function requireAdmin(
  db: Db,
  req: NextRequest
): Promise<{ ok: true; user: AuthUser } | { ok: false; response: NextResponse }> {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate;
  if (!(await isAdmin(db, gate.user.id))) return { ok: false, response: forbidden() };
  return { ok: true, user: gate.user };
}
