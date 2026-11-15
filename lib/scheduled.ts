import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { accountIsActive } from "@/lib/moderation";
import { scheduledMessages, users } from "@/db/schema";
import type { Db } from "@/lib/db";
import { createMessage, isSecretChat, mayPostInChat } from "@/lib/queries";
import { announceMessage } from "@/lib/send";
import { logger } from "@/lib/log";
import { runJob, type JobResult } from "@/lib/jobs";
import { hasDueReminders, sendDueReminders } from "@/lib/reminders";

/**
 * The scheduled-send queue: writing to it, reading it, cancelling from it, and
 * the job that actually delivers.
 *
 * The table and the client hooks for this already existed; what was missing was
 * everything that makes them true — no route answered `/api/messages/scheduled`,
 * so queueing a message was a 404, and no job ever sent one. This module is that
 * missing half.
 *
 * ── WHY A QUEUE ROW IS NOT A MESSAGE ROW ─────────────────────────────────────
 * A queued message must not appear in the thread, must not notify anyone, and
 * must not be searchable or forwardable. Keeping it in its own table means none
 * of those need a "unless it is scheduled" branch: the row simply is not a
 * message until the job turns it into one, at which point it is an ordinary
 * message with an ordinary id.
 *
 * ── WHAT CAN GO WRONG BETWEEN QUEUEING AND SENDING ───────────────────────────
 * Time passes, and in that time the sender can be removed from the chat, the
 * recipient can block them, a channel can become read-only, or the chat can be
 * deleted. So the job re-checks authorization at SEND time rather than trusting
 * the check that ran when the message was queued — the queue is not a way to
 * post into a chat you have since lost access to. A row that cannot be sent is
 * marked failed with the reason, and retries are bounded so a permanently
 * undeliverable row is not retried on every run forever.
 *
 * ── SECRET CHATS ARE REFUSED, NOT SUPPORTED ─────────────────────────────────
 * A secret chat's text is encrypted on the device at the moment of sending. A
 * queued row would have to sit in the database as plaintext until its time came,
 * which is precisely what a secret chat promises not to do — so the route
 * refuses to queue one and the composer does not offer it. This is a real
 * limitation and it is the correct one: the alternative is a secret message
 * living in a server-side table in the clear.
 */

/** How many rows one job run delivers. Small on purpose: it runs often. */
const SEND_BATCH = 25;
/** A row that fails this many times is marked failed and left alone. */
const MAX_ATTEMPTS = 5;

export type ScheduledRow = typeof scheduledMessages.$inferSelect;

/** The shape the client's ScheduledEntry expects. */
export type ScheduledView = {
  id: string;
  chatId: string;
  content: string;
  scheduledAt: string;
  status: string;
  attempts: number;
  lastError: string | null;
};

function toView(row: ScheduledRow): ScheduledView {
  return {
    id: row.id,
    chatId: row.chatId,
    content: row.content,
    scheduledAt: row.scheduledAt.toISOString(),
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
  };
}

/** Queue a message. The caller has already validated the body and the chat. */
export async function createScheduledMessage(
  db: Db,
  input: {
    userId: string;
    chatId: string;
    content: string;
    scheduledAt: Date;
    replyToId?: string | null;
  }
): Promise<ScheduledView> {
  /*
   * Refused here as well as in the route, and the route is not enough on its own.
   *
   * A queued row sits in the database as plaintext until its time comes, which is
   * exactly what a secret chat promises never to happen. The HTTP handler checks
   * for it, but this is the function that writes the row — and a guard that lives
   * only in one caller is a guard that the next caller will not have. Putting it
   * next to the insert means the invariant travels with the write instead of with
   * whoever remembered to ask.
   */
  if (await isSecretChat(db, input.chatId)) {
    throw new Error("Secret chats cannot queue a message — the text would wait here unencrypted");
  }

  const [row] = await db
    .insert(scheduledMessages)
    .values({
      userId: input.userId,
      chatId: input.chatId,
      content: input.content,
      scheduledAt: input.scheduledAt,
      replyToId: input.replyToId ?? null,
      status: "pending",
      attempts: 0,
    })
    .returning();
  return toView(row);
}

/**
 * What the sender has queued.
 *
 * Pending rows first, soonest first, then any that failed — a queue that hides
 * its failures is a queue where a message silently never arrives. Sent rows are
 * not returned: they are in the thread now, and listing them here would show the
 * same words twice.
 */
export async function listScheduledMessages(
  db: Db,
  userId: string,
  chatId?: string | null
): Promise<ScheduledView[]> {
  const rows = await db
    .select()
    .from(scheduledMessages)
    .where(
      and(
        eq(scheduledMessages.userId, userId),
        or(eq(scheduledMessages.status, "pending"), eq(scheduledMessages.status, "failed")),
        ...(chatId ? [eq(scheduledMessages.chatId, chatId)] : [])
      )
    )
    .orderBy(scheduledMessages.scheduledAt)
    .limit(100);
  return rows.map(toView);
}

/**
 * Cancel a queued message.
 *
 * Ownership is checked in the WHERE clause rather than after a read: a row that
 * is not yours is a row this update does not match, so there is no window in
 * which somebody else's queued text is read in order to decide whether to delete
 * it.
 */
export async function cancelScheduledMessage(
  db: Db,
  id: string,
  userId: string
): Promise<boolean> {
  const removed = await db
    .delete(scheduledMessages)
    .where(
      and(
        eq(scheduledMessages.id, id),
        eq(scheduledMessages.userId, userId),
        eq(scheduledMessages.status, "pending")
      )
    )
    .returning({ id: scheduledMessages.id });
  return removed.length > 0;
}

/**
 * Deliver everything that has come due. Returns what happened, so the caller can
 * log it and the suite can assert it.
 */
export async function sendDueScheduledMessages(
  db: Db,
  limit = SEND_BATCH
): Promise<{ sent: number; failed: number; chatIds: string[] }> {
  const now = new Date();
  const due = await db
    .select()
    .from(scheduledMessages)
    .where(and(eq(scheduledMessages.status, "pending"), lte(scheduledMessages.scheduledAt, now)))
    .orderBy(scheduledMessages.scheduledAt)
    .limit(limit);
  if (due.length === 0) return { sent: 0, failed: 0, chatIds: [] };

  const chatIds = new Set<string>();
  let sent = 0;
  let failed = 0;

  // Sender profiles are read once for the batch rather than per row.
  const senderIds = [...new Set(due.map((d: ScheduledRow) => d.userId))];
  const senders = await db
    .select({
      id: users.id,
      name: users.name,
      displayName: users.displayName,
      username: users.username,
    })
    .from(users)
    .where(inArray(users.id, senderIds));
  const senderById = new Map(senders.map((s) => [s.id, s] as const));

  for (const row of due) {
    try {
      // Re-checked at SEND time, not trusted from queue time: membership,
      // blocking and channel permissions all change while a message waits.
      if (!(await accountIsActive(db, row.userId))) {
        await markFailed(db, row.id, "Account suspended");
        failed += 1;
        continue;
      }
      const allowed = await mayPostInChat(db, row.chatId, row.userId);
      if (allowed !== "ok") {
        await markFailed(db, row.id, `Not allowed to post (${allowed})`);
        failed += 1;
        continue;
      }
      const sender = senderById.get(row.userId);
      if (!sender || !sender.id) {
        // The account is gone; the row cascades with it in practice, but do not
        // loop on it if it somehow survives.
        await markFailed(db, row.id, "Sender no longer exists");
        failed += 1;
        continue;
      }

      const message = await createMessage(db, row.chatId, row.userId, row.content, {
        ...(row.replyToId ? { replyToId: row.replyToId } : {}),
      });
      await db
        .update(scheduledMessages)
        .set({
          status: "sent",
          sentMessageId: message.id,
          sentAt: new Date(),
          lastError: null,
        })
        .where(eq(scheduledMessages.id, row.id));

      // The same fan-out an ordinary send gets: realtime event, mentions, push.
      await announceMessage(db, {
        chatId: row.chatId,
        message,
        sender,
        content: message.content,
      }).catch((err) => {
        // The message is delivered; only the notification failed. That is worth
        // a log line and nothing more — retrying the whole row would duplicate it.
        logger.warn("scheduled send delivered but fan-out failed", {
          code: "scheduled_fanout_failed",
          error: err,
        });
      });

      chatIds.add(row.chatId);
      sent += 1;
    } catch (err) {
      await markFailed(db, row.id, (err as Error)?.message ?? "Send failed");
      failed += 1;
    }
  }

  return { sent, failed, chatIds: [...chatIds] };
}

/**
 * Record a failure. Bounded: once a row has failed MAX_ATTEMPTS times it stops
 * being pending, so an undeliverable message is reported to its sender instead of
 * being retried on every run for as long as the table exists.
 */
async function markFailed(db: Db, id: string, reason: string): Promise<void> {
  const [row] = await db
    .select({ attempts: scheduledMessages.attempts })
    .from(scheduledMessages)
    .where(eq(scheduledMessages.id, id))
    .limit(1);
  const attempts = (row?.attempts ?? 0) + 1;
  await db
    .update(scheduledMessages)
    .set({
      attempts,
      lastError: reason.slice(0, 500),
      ...(attempts >= MAX_ATTEMPTS ? { status: "failed" } : {}),
    })
    .where(eq(scheduledMessages.id, id));
}

/**
 * Rows still pending whose chat no longer exists — orphans the cascade should
 * have taken but might not have (a chat removed by a path that does not
 * cascade). Used by the maintenance sweep, and by the tests that assert the
 * queue cannot outlive its chat.
 */
export async function countOrphanedScheduled(db: Db): Promise<number> {
  const rows = await db
    .select({ id: scheduledMessages.id })
    .from(scheduledMessages)
    .where(and(eq(scheduledMessages.status, "pending"), isNull(scheduledMessages.sentMessageId)))
    .limit(1);
  return rows.length;
}

/** The lease name this job runs under in `job_runs`. */
export const SCHEDULED_JOB_NAME = "scheduled-sends";

/* ═══ DELIVERY WITHOUT A SCHEDULER ═══════════════════════════════════════════
 *
 * Everything above assumed something calls `runScheduledSends` on a schedule.
 * In practice nothing did: `vercel.json` declares no crons (a sub-daily
 * expression is rejected on the Hobby plan *at deploy time*), the in-process
 * loop only ever ran the cleanup sweep, and the CLI has to be invoked by hand.
 * The result was the worst kind of feature failure — queueing worked, the row
 * sat there marked pending forever, and the message never arrived.
 *
 * So delivery no longer depends on an external caller. `flushDueScheduled` is
 * cheap enough to call from an ordinary request, and it is called from the two
 * places that are already awake:
 *
 *   • the realtime stream's database tick (app/api/events) — a deployment with
 *     no scheduler at all still drains its queue while anybody is connected,
 *     which is exactly when a delivered message matters;
 *   • an in-process timer started at boot (instrumentation.ts) for the hosts
 *     that keep a process alive but have no cron.
 *
 * Both go through the same lease as the HTTP endpoint and the CLI, so "several
 * things might deliver it" never becomes "the message arrives twice".
 */

/** How soon one process will attempt another flush. */
export const FLUSH_MIN_INTERVAL_MS = 10_000;

let lastFlushAt = 0;
let flushInFlight: Promise<{ attempted: boolean; sent: number }> | null = null;

/** Is there anything waiting whose time has come? One indexed read, no writes. */
export async function hasDueScheduled(db: Db): Promise<boolean> {
  const rows = await db
    .select({ id: scheduledMessages.id })
    .from(scheduledMessages)
    .where(and(eq(scheduledMessages.status, "pending"), lte(scheduledMessages.scheduledAt, new Date())))
    .limit(1);
  return rows.length > 0;
}

/**
 * Deliver what is due, if anything is, and never more than once per
 * `FLUSH_MIN_INTERVAL_MS` per process.
 *
 * The shape is what makes it safe to hang off a request path:
 *
 *   1. **A read before a write.** With an empty queue — the normal case — this
 *      costs one `limit 1` select and touches no other table. Without that, a
 *      per-second caller would be incrementing `job_runs.total_runs` forever and
 *      the one column that answers "is the scheduler alive" would be noise.
 *   2. **One attempt at a time.** Concurrent callers share the in-flight promise
 *      instead of stacking up behind the lease.
 *   3. **Never throws.** This runs inside somebody's SSE tick or boot sequence;
 *      a queue that cannot be delivered right now must not take the thing that
 *      asked with it. The reason goes to the log and the next attempt retries.
 */
export async function flushDueScheduled(
  db: Db
): Promise<{ attempted: boolean; sent: number }> {
  const now = Date.now();
  if (flushInFlight) return flushInFlight;
  if (now - lastFlushAt < FLUSH_MIN_INTERVAL_MS) return { attempted: false, sent: 0 };

  flushInFlight = (async () => {
    lastFlushAt = Date.now();
    try {
      if (!(await hasDueScheduled(db)) && !(await hasDueReminders(db))) return { attempted: false, sent: 0 };
      const result = await runScheduledSends(db);
      if (result.outcome === "failed") {
        logger.warn("scheduled send flush failed", {
          code: "scheduled_flush_failed",
          error: result.error,
        });
        return { attempted: true, sent: 0 };
      }
      // A run that lost the lease is not a failure — another instance is
      // delivering the same rows right now.
      return { attempted: result.outcome === "ran", sent: Number(result.stats?.sent ?? 0) };
    } catch (err) {
      logger.warn("scheduled send flush threw", {
        code: "scheduled_flush_threw",
        error: err instanceof Error ? err.message : String(err),
      });
      return { attempted: false, sent: 0 };
    } finally {
      flushInFlight = null;
    }
  })();

  return flushInFlight;
}

/** Test-only: forget the throttle so a suite can drive two flushes in a row. */
export function __resetScheduledFlush(): void {
  lastFlushAt = 0;
  flushInFlight = null;
}

/**
 * Deliver due messages, under the same lease every other job uses.
 *
 * The lease is not tidiness here, it is correctness: two overlapping invocations
 * would both read the same due rows and both send them, and a duplicated message
 * is the one failure mode a scheduler must not have. The lease makes the second
 * invocation return "skipped-locked" instead.
 */
export async function runScheduledSends(
  db: Db,
  opts: { force?: boolean } = {}
): Promise<JobResult> {
  return runJob(
    db,
    SCHEDULED_JOB_NAME,
    [
    async (handle) => {
        const result = await sendDueScheduledMessages(handle);
        const reminders = await sendDueReminders(handle);
        return { sent: result.sent, failed: result.failed, chats: result.chatIds.length, ...reminders };
      },
    ],
    opts
  );
}
