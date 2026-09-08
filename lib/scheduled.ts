import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { scheduledMessages, users } from "@/db/schema";
import { createMessage, findMessageByClientKey, isUniqueViolation, mayPostInChat } from "@/lib/queries";
import { announceMessage } from "@/lib/send";
import { increment, logger } from "@/lib/log";

/**
 * Scheduled sends: a row in a queue, and one sweep that turns due rows into
 * messages.
 *
 * WHY A QUEUE TABLE AND NOT A FUTURE-DATED MESSAGE — db/schema.ts spells the
 * reason out, and it is the reason that matters: a row in `messages` dated ahead of
 * now would have to be excluded from every read path in the app (thread pages,
 * unread counts, chat-list previews, search, realtime replay), and one forgotten
 * WHERE clause is a message that arrives early. A queue needs no such discipline:
 * the thread cannot show what the thread does not contain.
 *
 * WHY THE SWEEP IS IDEMPOTENT — a cron on a serverless platform can be invoked
 * twice, overlap itself, or die between "delivered" and "recorded as delivered".
 * Three things make that survivable, and they are the whole design:
 *
 *   1. the claim is ONE statement (a CTE that locks the rows it picks and flips
 *      them to `sending`), so two overlapping sweeps never both see a row as
 *      pending;
 *   2. the message's `clientKey` is the queue row's own id, so even if a delivery
 *      is repeated — a crash after the insert, a reclaimed `sending` row — the
 *      second send cannot create a second message. It hits the unique index on
 *      (chat, sender, key), and that conflict is the SUCCESS path, not an error;
 *   3. `attempts` bounds the retries, so a chat the sender has left produces a
 *      failed row and a log line instead of a job that tries forever.
 *
 * Delivery is `createMessage` + `announceMessage` — the same two calls a person
 * pressing send makes. A scheduled message is not a second-class message: it gets
 * the participant check, the realtime event, the mute and quiet-hours policy, and
 * the push fan-out, because it goes through the code that has them.
 */

export const SCHEDULED_BATCH = 25;
export const SCHEDULED_MAX_ATTEMPTS = 3;
export const SCHEDULED_MIN_LEAD_MS = 30_000;
export const SCHEDULED_MAX_LEAD_MS = 1000 * 60 * 60 * 24 * 366;

export type ScheduledEntry = {
  id: string;
  chatId: string;
  content: string;
  scheduledAt: string;
  status: string;
  attempts: number;
  lastError: string | null;
};

type ClaimedRow = {
  id: string;
  userId: string;
  chatId: string;
  content: string | null;
  replyToId: string | null;
  attempts: number;
};

function toEntry(row: typeof scheduledMessages.$inferSelect): ScheduledEntry {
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

export async function scheduleMessage(
  db: Db,
  args: { userId: string; chatId: string; content: string; scheduledAt: Date; replyToId?: string | null }
): Promise<ScheduledEntry> {
  const [row] = await db
    .insert(scheduledMessages)
    .values({
      userId: args.userId,
      chatId: args.chatId,
      content: args.content.trim(),
      scheduledAt: args.scheduledAt,
      replyToId: args.replyToId ?? null,
    })
    .returning();
  return toEntry(row);
}

/** What this user has queued, soonest first — the composer's list. */
export async function listScheduled(db: Db, userId: string, chatId?: string | null): Promise<ScheduledEntry[]> {
  const rows = await db
    .select()
    .from(scheduledMessages)
    .where(
      and(
        eq(scheduledMessages.userId, userId),
        eq(scheduledMessages.status, "pending"),
        chatId ? eq(scheduledMessages.chatId, chatId) : undefined
      )
    )
    .orderBy(asc(scheduledMessages.scheduledAt))
    .limit(50);
  return rows.map(toEntry);
}

/**
 * Cancel one queued send.
 *
 * `userId` is in the WHERE clause rather than checked afterwards: "is this yours"
 * and "is it still pending" are one indexed UPDATE, so a cancel cannot race a
 * delivery into cancelling a row that has already been sent (the row would be
 * `sent` by then, and this returns false, which is the truth).
 */
export async function cancelScheduled(db: Db, id: string, userId: string): Promise<boolean> {
  const [row] = await db
    .update(scheduledMessages)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(scheduledMessages.id, id),
        eq(scheduledMessages.userId, userId),
        eq(scheduledMessages.status, "pending")
      )
    )
    .returning({ id: scheduledMessages.id });
  return !!row;
}

/**
 * The sweep: claim due rows and deliver them.
 *
 * Rows already marked `sending` are reclaimed on purpose — that state means "some
 * instance was here", and on a platform that freezes functions mid-request it can
 * equally mean "an instance died here". Reclaiming is safe because of the
 * clientKey; NOT reclaiming is what would leave a message stuck in limbo while the
 * log says the job is healthy.
 */
export async function sweepScheduledMessages(db: Db, now = new Date()): Promise<Record<string, number>> {
  const stats = { "scheduled.delivered": 0, "scheduled.failed": 0, "scheduled.reclaimed": 0 };

  // One statement, so the pick and the flip are the same instant. `FOR UPDATE SKIP
  // LOCKED` keeps a second concurrent sweep from queueing behind the rows being
  // delivered — it takes the next batch instead, which is what makes overlapping
  // cron invocations a non-event rather than a timeout.
  const claimedResult = (await db.execute(sql`
    WITH picked AS (
      SELECT id
      FROM scheduled_messages
      WHERE scheduled_at <= ${now}
        AND (status = 'pending' OR (status = 'sending' AND attempts < ${SCHEDULED_MAX_ATTEMPTS}))
      ORDER BY scheduled_at
      LIMIT ${SCHEDULED_BATCH}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE scheduled_messages m
    SET status = 'sending', attempts = m.attempts + 1
    FROM picked p
    WHERE m.id = p.id
    RETURNING m.id, m.user_id AS "userId", m.chat_id AS "chatId", m.content,
              m.reply_to_id AS "replyToId", m.attempts AS attempts
  `)) as unknown as { rows?: ClaimedRow[] } | ClaimedRow[];
  // Same driver split the rate limiter has to allow for: drizzle hands back a bare
  // array on one driver and `{ rows }` on the other, and "no rows" read from the
  // wrong shape looks exactly like "nothing is due" — a job that reports success
  // while every queue in the app silently stops moving.
  const claimed = Array.isArray(claimedResult) ? claimedResult : (claimedResult?.rows ?? []);

  for (const row of claimed) {
    if (row.attempts > 1) stats["scheduled.reclaimed"] += 1;
    try {
      await deliverOne(db, row);
      stats["scheduled.delivered"] += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await markFailed(db, row.id, row.attempts, message);
      stats["scheduled.failed"] += 1;
      // The cause of a failed delivery is a log line, never a queue field a
      // different user could read: driver errors quote queries, and a query here
      // contains a message body.
      logger.warn("scheduled delivery failed", {
        code: "scheduled_delivery_failed",
        scheduledId: row.id,
        attempts: row.attempts,
      });
      increment("scheduled.failed");
    }
  }

  // Anything still `sending` past the attempt budget is finished, in the only
  // direction left: failed. Without this it would sit claimed and outliving every
  // later sweep.
  const exhausted = await db
    .update(scheduledMessages)
    .set({ status: "failed", lastError: "Gave up after repeated attempts" })
    .where(
      and(
        eq(scheduledMessages.status, "sending"),
        gt(scheduledMessages.attempts, SCHEDULED_MAX_ATTEMPTS)
      )
    )
    .returning({ id: scheduledMessages.id });
  stats["scheduled.failed"] += exhausted.length;

  return stats;
}

/** Deliver one claimed row. Throwing means "retry me"; returning means "done". */
async function deliverOne(db: Db, row: ClaimedRow): Promise<void> {
  const post = await mayPostInChat(db, row.chatId, row.userId);
  if (post !== "ok") {
    // A chat the sender can no longer post in is not a transient failure — a
    // blocked member, a channel they left, a block that appeared since they typed
    // it. Retrying for hours would be the same refusal, delivered later.
    throw new Error(post === "blocked" ? "You blocked this person" : "This chat no longer accepts your messages");
  }

  const [sender] = await db
    .select({ id: users.id, name: users.name, displayName: users.displayName, username: users.username })
    .from(users)
    .where(eq(users.id, row.userId))
    .limit(1);
  if (!sender) throw new Error("The sender no longer exists");

  let message: Awaited<ReturnType<typeof createMessage>>;
  try {
    message = await createMessage(db, row.chatId, row.userId, row.content, {
      type: "text",
      replyToId: row.replyToId,
      // The queue row IS the idempotency key. A reclaimed or duplicated delivery
      // lands on the unique index instead of on the recipient's phone twice.
      clientKey: row.id,
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await findMessageByClientKey(db, row.chatId, row.userId, row.id);
    if (!existing) throw err;
    // Already delivered by the attempt that raced us: close the row, send nothing
    // else. No announce — the winner announced.
    await markSent(db, row.id, existing.id);
    return;
  }

  await announceMessage(db, {
    chatId: row.chatId,
    message,
    sender,
    content: row.content,
  });

  await markSent(db, row.id, message.id);
}

async function markSent(db: Db, id: string, messageId: string): Promise<void> {
  const now = new Date();
  await db
    .update(scheduledMessages)
    .set({ status: "sent", sentMessageId: messageId, sentAt: now, lastError: null })
    .where(and(eq(scheduledMessages.id, id), isNull(scheduledMessages.sentAt)));
}

async function markFailed(db: Db, id: string, attempts: number, reason: string): Promise<void> {
  // The row goes back to `sending`-adjacent bookkeeping rather than staying
  // pending: `failed` is the state the sweep's WHERE clause does not pick up, so
  // the attempt budget in the claim decides when a row stops being retried, and
  // one number (attempts) is what an operator reads.
  const status = attempts >= SCHEDULED_MAX_ATTEMPTS ? "failed" : "pending";
  await db
    .update(scheduledMessages)
    .set({
      status,
      lastError: reason.replace(/\s+/g, " ").slice(0, 200),
    })
    // The claim is the lock, so only a row still marked `sending` may be written
    // back. A sweeper that was frozen mid-delivery and wakes up late therefore
    // cannot hand a row back to the queue that another instance has already
    // retried, delivered, or cancelled.
    .where(and(eq(scheduledMessages.id, id), eq(scheduledMessages.status, "sending")));
}

/** Rows waiting for a chat, for the "scheduled" badge in the composer. */
export async function countScheduledForChat(db: Db, userId: string, chatId: string): Promise<number> {
  const rows = await db
    .select({ id: scheduledMessages.id })
    .from(scheduledMessages)
    .where(
      and(
        eq(scheduledMessages.userId, userId),
        eq(scheduledMessages.chatId, chatId),
        or(eq(scheduledMessages.status, "pending"), eq(scheduledMessages.status, "sending"))
      )
    )
    .limit(51);
  return rows.length;
}

/** Anything still queued from a deleted account should not fire later. */
export async function dropScheduledForUser(db: Db, userId: string): Promise<number> {
  const rows = await db
    .update(scheduledMessages)
    .set({ status: "cancelled", lastError: "Account deleted" })
    .where(and(eq(scheduledMessages.userId, userId), eq(scheduledMessages.status, "pending")))
    .returning({ id: scheduledMessages.id });
  return rows.length;
}
