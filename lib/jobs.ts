import { and, eq, getTableName, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./db";
import {
  chatEvents,
  chatInvites,
  chatParticipants,
  directCallHistory,
  fileObjects,
  jobRuns,
  linkPreviews,
  listeningSessions,
  loginEvents,
  messageReminders,
  rateLimits,
  sessions,
  uploadIntents,
  userStories,
  verifications,
} from "@/db/schema";
// music_play_history is pruned via lib/music/queries.prunePlayHistory — imported
// lazily inside the sweep so the jobs module does not pull provider code.
import { expireTimedMedia, unreferencedObjectKeys } from "./queries";
import { anyBlobStoreConfigured, deleteObject, reconcileBlobStores } from "./storage";
import { notifyChat } from "./realtime";
import { increment, logger } from "./log";
import {
  CALL_HISTORY_RETENTION_MS,
  LINK_PREVIEW_RETENTION_MS,
  LOGIN_EVENT_RETENTION_MS,
  RATE_LIMIT_RETENTION_MS,
  REMINDER_RETENTION_MS,
  UPLOAD_INTENT_TTL_MS,
} from "./constants";

/**
 * Scheduled maintenance, in the database, idempotent by construction.
 *
 * ── WHY A JOB TABLE AT ALL ──────────────────────────────────────────────────
 * Two things make a naive `setInterval` cleanup wrong here. First, a platform
 * cron can overlap itself: a slow run is not cancelled when the next tick fires,
 * so two sweeps end up touching the same rows — double-deleting, or racing a
 * "count then delete" into removing a row that just became referenced. Second,
 * the Neon HTTP driver has no transactions and no advisory locks, so the usual
 * fix (SELECT … FOR UPDATE) is unavailable.
 *
 * `job_runs.locked_until` is therefore a lease claimed with a single conditional
 * statement — the compare-and-set *is* the statement, so there is no window
 * between reading and deciding:
 *
 *     insert … on conflict (name) do update
 *        set locked_until = …, total_runs = total_runs + 1
 *      where job_runs.locked_until is null or job_runs.locked_until < now()
 *     returning name
 *
 * A row comes back only for the instance that won the race. The loser returns
 * "skipped" rather than queueing, because every sweep here is periodic: missing
 * one tick costs nothing, duplicating one costs a stampede.
 *
 * ── IDEMPOTENCE ─────────────────────────────────────────────────────────────
 * Every sweep is delete-by-predicate or expire-by-timestamp — never "delete the
 * next 500 rows I remember". Running one twice, out of order, or after a crash
 * mid-batch leaves the same end state, which is what makes bounded batches safe:
 * an interrupted run is not a state that needs repairing, just a job that has
 * not finished yet.
 *
 * ── WHY NO TRANSACTION AROUND THE SELECT/DELETE PAIR ─────────────────────────
 * Batching is two statements (choose ids, delete them) with nothing between them.
 * That is deliberate rather than an oversight: the rows this job deletes are all
 * *already invalid* (expired, orphaned, stale) by a predicate that re-evaluates
 * on every pass, so the worst case of the gap is deleting a row that a user
 * re-validated in the last few milliseconds — which the next read turns into "
 * link expired, request a new one", the same message as any other race on an
 * expiring token. A transaction would not remove that race anyway, because the
 * *user-facing* check happens in a different request.
 *
 * ── WHAT IS DELIBERATELY NOT HERE ───────────────────────────────────────────
 * No job creates user-visible state, and no job sends email. A maintenance sweep
 * that fails should be retried quietly, not mail a hundred people about a
 * half-completed prune.
 */

/** How long a sweep may hold its lease. Past this, another run may take over. */
const LEASE_MS = 9 * 60 * 1000;

/** Identity of this process, recorded in `locked_by` for "who is holding it". */
const INSTANCE_ID = `${process.env.VERCEL_REGION ?? process.env.HOSTNAME ?? "local"}:${randomUUID()
  .slice(0, 8)
  .replace(/-/g, "")}`;

export type JobOutcome = "ran" | "skipped-locked" | "failed";

export type JobResult = {
  name: string;
  outcome: JobOutcome;
  /** Counts per sweep — numbers only, never ids, keys, or contents. */
  stats?: Record<string, number>;
  /** Present only for a failed run, and always truncated: the raw cause is in the log. */
  error?: string;
  durationMs: number;
};

/** Rows per DELETE, and how many DELETEs one sweep may issue in one run. */
const BATCH_SIZE = 500;
const MAX_BATCHES = 20;

/* ═══ LEASE ═════════════════════════════════════════════════════════════════ */

/**
 * Claim the lease for one job, or return false when somebody else holds it.
 *
 * `on conflict do nothing`… no: the `where` clause is the whole mechanism, and it
 * also handles the very first run, where the row does not exist yet and the insert
 * itself is the claim.
 */
async function claimLease(db: Db, name: string, leaseMs: number): Promise<boolean> {
  const until = new Date(Date.now() + leaseMs);
  const claimed = await db
    .insert(jobRuns)
    .values({
      name,
      lockedUntil: until,
      lockedBy: INSTANCE_ID,
      lastStartedAt: new Date(),
      totalRuns: 1,
    })
    .onConflictDoUpdate({
      target: jobRuns.name,
      // `total_runs + 1`, not `= 1`: an operator's first question about a
      // scheduled job is "has this actually been running", and a column that is
      // always 1 answers it wrongly — the most dangerous kind of dashboard.
      set: {
        lockedUntil: until,
        lockedBy: INSTANCE_ID,
        lastStartedAt: new Date(),
        totalRuns: sql`${jobRuns.totalRuns} + 1`,
      },
      setWhere: or(isNull(jobRuns.lockedUntil), lt(jobRuns.lockedUntil, new Date()))!,
    })
    .returning({ name: jobRuns.name });
  return claimed.length > 0;
}

/**
 * Record the outcome and release the lease.
 *
 * Releasing unconditionally is correct: the only writer at this point is the
 * holder (this function is called from the run that claimed it), and a run that
 * overran its lease should not keep blocking the schedule — the next tick simply
 * claims it again.
 *
 * Never throws. The sweep already happened; losing the audit row must not turn a
 * successful cleanup into a failed one.
 */
async function recordRun(
  db: Db,
  name: string,
  outcome: JobOutcome,
  stats: Record<string, number> | undefined,
  error: string | undefined,
  startedAt: number
): Promise<void> {
  try {
    const failed = outcome === "failed";
    await db
      .update(jobRuns)
      .set({
        lockedUntil: null,
        lockedBy: null,
        lastFinishedAt: new Date(),
        // Compact JSON of counters — deliberately not the rows touched, which
        // would put user content (object keys, chat ids) into an operational
        // table that support staff read.
        lastResult: outcome === "skipped-locked" ? null : JSON.stringify(stats ?? {}),
        lastError: failed ? (error ?? "unknown").slice(0, 500) : null,
        consecutiveFailures: failed ? sql`${jobRuns.consecutiveFailures} + 1` : 0,
      })
      .where(eq(jobRuns.name, name));
  } catch (err) {
    logger.warn("job bookkeeping failed", {
      code: "job_record_failed",
      job: name,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (outcome === "ran") {
    increment("job.ran");
    logger.info("job finished", { code: "job_ran", job: name, durationMs: Date.now() - startedAt, ...(stats ?? {}) });
  }
}

/* ═══ GENERIC BATCHED DELETE ════════════════════════════════════════════════ */

/**
 * Delete everything matching `where`, in bounded batches.
 *
 * Returns the number of rows removed. `maxBatches` bounds one run so a table that
 * has been accumulating for a month cannot exceed the function's time budget —
 * the next run continues, because the predicate is still true for whatever is left.
 */
async function deleteInBatches<K extends string>(
  db: Db,
  table: { [key in K]: unknown } & { _: { name: string } },
  keyColumn: K,
  where: SQL,
  opts: { batchSize?: number; maxBatches?: number } = {}
): Promise<number> {
  const size = opts.batchSize ?? BATCH_SIZE;
  const maxBatches = opts.maxBatches ?? MAX_BATCHES;
  const physical = getTableName(table as never);
  // Guard before interpolation: the name comes from the schema, but a raw
  // identifier built from anything else at all would be an injection point.
  if (!/^[a-z_][a-z0-9_]*$/.test(physical)) throw new Error(`[jobs] refusing unexpected table name "${physical}"`);
  const keyName = (table[keyColumn] as unknown as { name: string }).name;
  if (!/^[a-z_][a-z0-9_]*$/.test(keyName)) throw new Error(`[jobs] refusing unexpected key column "${keyName}"`);

  let removed = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = await db
      .select({ id: (table as never)[keyColumn] })
      .from(table as never)
      .where(where)
      .limit(size);
    if (rows.length === 0) break;
    const ids = rows.map((row: { id: string | number }) => row.id);
    await db.delete(table as never).where(inArray((table as never)[keyColumn] as never, ids));
    removed += ids.length;
    if (ids.length < size) break;
  }
  return removed;
}

/* ═══ SWEEPS ════════════════════════════════════════════════════════════════ */

/**
 * Self-destruct media whose countdown finished.
 *
 * Delegates to `expireTimedMedia`, which already deletes in a bounded pass and
 * removes the object bytes; this only adds the notification and the counters. It
 * runs FIRST in the job because it is the sweep with a user-visible consequence —
 * a backlog in the housekeeping below must never delay an expiry that somebody is
 * waiting on.
 */
export async function sweepTimedMedia(db: Db): Promise<Record<string, number>> {
  const { removed, chatIds } = await expireTimedMedia(db);
  // A tile that just expired has to be broadcast, or a recipient keeps showing a
  // photo that no longer exists on the server and cannot be re-opened.
  for (const chatId of chatIds.slice(0, 50)) {
    await notifyChat(db, chatId, "message-update");
  }
  return { "timed-media.expired": removed, "timed-media.chats-notified": chatIds.length };
}

/**
 * Sessions past their expiry date.
 *
 * Better Auth checks `expires_at` on every read, so this is *not* the mechanism
 * that ends a session — that would be a dangerous thing to delegate to a cron.
 * This is the one that stops the table growing forever: sign-in looks a token up
 * through that table, and an index on a bloated heap is a slower login for
 * everyone.
 */
export async function sweepExpiredSessions(db: Db): Promise<Record<string, number>> {
  const removed = await deleteInBatches(db, sessions, "id", lt(sessions.expiresAt, new Date()), {
    batchSize: 1000,
    maxBatches: 10,
  });
  return { "sessions.expired": removed };
}

/**
 * Expired single-use tokens: password resets and verification links.
 *
 * The rows least acceptable to leave behind. An expired token cannot be redeemed
 * (the same timestamp is re-checked at redemption), but it is still a string that
 * *was* a credential, so removing it shrinks the window in which a database dump
 * is worth anything. Runs before anything that could take longer.
 */
export async function sweepExpiredTokens(db: Db): Promise<Record<string, number>> {
  const removed = await deleteInBatches(db, verifications, "id", lt(verifications.expiresAt, new Date()), {
    batchSize: 1000,
    maxBatches: 10,
  });
  return { "tokens.expired": removed };
}

/**
 * Rate-limit buckets outside any window that could still be consulted.
 *
 * Without this the table keeps one permanent row per (ip, path) ever seen, and
 * the limiter's own single-statement upsert slows down — the one table whose
 * latency sits directly in the request path. The cutoff is the widest window in
 * LIMITS plus a margin, so no decision can ever read a row this deletes.
 */
export async function sweepStaleRateBuckets(db: Db): Promise<Record<string, number>> {
  const cutoff = new Date(Date.now() - RATE_LIMIT_RETENTION_MS);
  const removed = await deleteInBatches(db, rateLimits, "key", lt(rateLimits.updatedAt, cutoff), {
    batchSize: 2000,
    maxBatches: 10,
  });
  return { "rate-limits.stale": removed };
}

/**
 * Realtime events nobody will resume from.
 *
 * Delegated so the two retention windows (short for typing, a day for content)
 * stay defined in lib/events.ts instead of being duplicated here and drifting.
 */
export async function sweepChatEvents(db: Db): Promise<Record<string, number>> {
  const { pruneChatEventsBatch } = await import("./events");
  const pruned = await pruneChatEventsBatch(db);
  const listening = await deleteInBatches(db, listeningSessions, "id", lt(listeningSessions.expiresAt, new Date()), { batchSize: 2000, maxBatches: 10 });
  return { "events.typing-pruned": pruned.typing, "events.content-pruned": pruned.other, "listening.expired": listening };
}

/**
 * Message reminders that have already been delivered.
 *
 * The row is deleted only once it has *fired* — a pending reminder is a promise
 * to the person who set it, and no retention window may eat it before the job
 * that sends it has claimed it. `notified_at` is set by that claim
 * (lib/reminders.ts), so "notified and older than the window" is exactly "spent".
 *
 * Without this sweep the table only grows: the due-scan runs with
 * `notified_at is null`, so spent rows are never read again, and the index they
 * sit in is the one the scan walks.
 */
export async function sweepNotifiedReminders(db: Db, now: Date): Promise<Record<string, number>> {
  const removed = await deleteInBatches(
    db,
    messageReminders,
    "id",
    and(
      isNotNull(messageReminders.notifiedAt),
      lt(messageReminders.notifiedAt, new Date(now.getTime() - REMINDER_RETENTION_MS))
    )!,
    { batchSize: 1000, maxBatches: 20 }
  );
  return { "reminders.pruned": removed };
}

/**
 * Direct-call history past its retention window.
 *
 * Retention is measured from `started_at`, not from the end of the call, so a row
 * whose caller crashed before it could be closed still leaves — otherwise the
 * un-ended rows are exactly the ones that never expire. The API returns the last
 * 100 rows, so nothing a user can still scroll to is removed first.
 */
export async function sweepOldCallHistory(db: Db, now: Date): Promise<Record<string, number>> {
  const removed = await deleteInBatches(
    db,
    directCallHistory,
    "id",
    lt(directCallHistory.startedAt, new Date(now.getTime() - CALL_HISTORY_RETENTION_MS)),
    { batchSize: 1000, maxBatches: 20 }
  );
  return { "call-history.pruned": removed };
}

/**
 * Game sessions nobody will open again: invites past their 7-day deadline and
 * active games gone stale (30 days without a move) or orphaned by an account
 * deletion.
 *
 * The lazy expiry inside every single-game read keeps the games people DO open
 * current; this sweep is the backstop for the rest, so hub lists and turn
 * counts never filter a growing pile of dead rows. It flips statuses — it never
 * deletes: an expired or finished game is a record both players can still look
 * at, and the card in their chat has to keep resolving. Imported lazily like
 * the events sweep: lib/games/queries carries the realtime and message layers,
 * and the jobs module stays light.
 */
export async function sweepGames(db: Db, now: Date): Promise<Record<string, number>> {
  const { sweepExpiredGames } = await import("./games/queries");
  const swept = await sweepExpiredGames(db, now);
  return { "games.expired": swept.expired, "games.abandoned": swept.abandoned };
}

/**
 * Expired or revoked invite links.
 *
 * A row that can no longer be redeemed is not itself a security hole (redemption
 * re-checks expiry and revocation). It is deleted because invite codes are the one
 * place where a dead row still names a chat: a table of them is a map of rooms
 * that used to exist, and "the link is gone" is the true state anyway.
 */
export async function sweepExpiredInvites(db: Db): Promise<Record<string, number>> {
  const now = new Date();
  // Drizzle's operator objects cannot express "expired OR revoked" across two
  // nullable columns without a nested or(), so the predicate is written once in
  // SQL — with the timestamps as *parameters* (`${now}`), never interpolated text.
  const removed = await deleteInBatches(
    db,
    chatInvites,
    "id",
    sql`(${chatInvites.expiresAt} is not null and ${chatInvites.expiresAt} < ${now}) or ${chatInvites.revokedAt} is not null`
  );
  return { "invites.removed": removed };
}

/**
 * Sign-in history, bounded.
 *
 * The value of a login event is concentrated in the recent past — "have there
 * been failures on this account *lately*" — and the retention window has to be
 * long enough to spot a slow credential-stuffing campaign but not indefinite,
 * because every row carries an IP address and a user agent.
 */
export async function sweepLoginEvents(db: Db): Promise<Record<string, number>> {
  const cutoff = new Date(Date.now() - LOGIN_EVENT_RETENTION_MS);
  const removed = await deleteInBatches(db, loginEvents, "id", lt(loginEvents.createdAt, cutoff), {
    batchSize: 2000,
  });
  return { "login-events.pruned": removed };
}

/**
 * Expired link previews.
 *
 * The table is a cache, and a cache with no eviction is just a slow leak: every
 * URL anybody ever pasted would sit there with its title and description forever.
 * The read path already refuses anything older than the TTL, so a row past that
 * age is unreachable by definition — deleting it cannot change what anyone sees,
 * which is the property worth having for a sweep that runs unattended.
 *
 * Negative results are deleted on the same schedule on purpose. A row that says
 * "this host was unreachable" is what stops the app dialling it every page view,
 * and once it expires the next reader tries again — which is the intended
 * behaviour, not a regression: a temporarily down site should get a fresh chance
 * after a week, not be remembered as dead forever.
 */
/**
 * Keep music_play_history to the newest 500 rows per user. Insert-only on the
 * request path; this is the only place rows leave the table (aside from account
 * cascade). Cheap when nobody has played anything.
 */
export async function sweepMusicHistory(db: Db): Promise<Record<string, number>> {
  const { prunePlayHistory } = await import("@/lib/music/queries");
  const removed = await prunePlayHistory(db);
  return { "music-history.pruned": removed };
}

export async function sweepLinkPreviews(db: Db): Promise<Record<string, number>> {
  const cutoff = new Date(Date.now() - LINK_PREVIEW_RETENTION_MS);
  const removed = await deleteInBatches(db, linkPreviews, "urlHash", lt(linkPreviews.updatedAt, cutoff), {
    batchSize: 1000,
  });
  return { "link-previews.pruned": removed };
}

/**
 * Uploads that never finished: object first, row second.
 *
 * Two orders are possible and only one is safe. Delete the ROW first, and an
 * object that completes in the gap between the two statements is orphaned forever
 * — nothing points at it, so nothing will ever remove it. Delete the OBJECT first
 * and the worst case is a row describing bytes that are gone, which this same
 * sweep resolves on the next pass (deleting an already-absent object is a no-op).
 *
 * A `completed` intent that never became an attachment is collected too: that is
 * exactly the shape of "user picked a file, then closed the tab".
 */
export async function sweepUploadIntents(
  db: Db,
  now = new Date()
): Promise<Record<string, number>> {
  const rows = await db
    .select({ key: uploadIntents.objectKey, id: uploadIntents.id })
    .from(uploadIntents)
    .where(
      or(
        and(isNull(uploadIntents.attachedAt), lt(uploadIntents.expiresAt, now)),
        // A pending intent is unfinished regardless of its own expiry: the TTL is
        // the backstop for a client that died before it could mark anything.
        and(eq(uploadIntents.status, "pending"), lt(uploadIntents.createdAt, new Date(now.getTime() - UPLOAD_INTENT_TTL_MS)))
      )
    )
    .limit(BATCH_SIZE);

  let objects = 0;
  let removed = 0;
  let deferred = 0;
  for (const row of rows) {
    try {
      await deleteObject(row.key);
      objects++;
    } catch (err) {
      // Storage is unreachable. Keep the row so the next run retries: dropping the
      // retry here is precisely how an orphan becomes permanent.
      deferred++;
      logger.warn("orphan upload object could not be deleted", {
        code: "upload_delete_failed",
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    await db.delete(uploadIntents).where(eq(uploadIntents.id, row.id));
    removed++;
  }
  return {
    "uploads.objects-removed": objects,
    "uploads.rows-removed": removed,
    "uploads.retries-deferred": deferred,
  };
}

/**
 * Objects in the Postgres fallback store that nothing references.
 *
 * `file_objects` is the zero-config backend, and its rows are megabytes each —
 * the one table where a leak is measured in database size, hence in money and in
 * restore time. `unreferencedObjectKeys` answers "does any attachment, avatar or
 * intent still point here?" and this deletes only what it vouches for, after a
 * grace period so an upload whose message row is still being written cannot be
 * swept out from under itself.
 */
export const ORPHAN_GRACE_MS = 15 * 60 * 1000;

export async function sweepOrphanObjects(db: Db, now = new Date()): Promise<Record<string, number>> {
  const candidates = await db
    .select({ key: fileObjects.key })
    .from(fileObjects)
    .where(lt(fileObjects.createdAt, new Date(now.getTime() - ORPHAN_GRACE_MS)))
    .limit(BATCH_SIZE);
  if (candidates.length === 0) return { "objects.scanned": 0, "objects.removed": 0 };

  const keys = candidates.map((row) => row.key);
  // Three authorities, and all have to say "garbage": nothing references the
  // key, no upload intent is still holding it open, and no catalog row
  // (audio or artwork) points at it. The third is easy to miss: catalog songs
  // are served from /api/music/song/[id]/stream, never through an attachment,
  // so `unreferencedObjectKeys` cannot see them. Once the attached intent's
  // TTL passes, only the catalog row is still holding the bytes — without
  // this check the sweep would delete a live song a day after its intent
  // expired. (On the blob backend fileObjects is empty and this sweep never
  // reaches a catalog key; this guard is what protects the Postgres backend.)
  const { keysWithLiveIntent } = await import("./uploads");
  const { catalogKeysExist } = await import("./music/catalog");
  const inFlight = await keysWithLiveIntent(db, keys);
  const catalogReferenced = await catalogKeysExist(db, keys);
  const removable = await unreferencedObjectKeys(
    db,
    keys.filter((k) => !inFlight.has(k) && !catalogReferenced.has(k))
  );
  let removed = 0;
  if (removable.length) {
    await db.delete(fileObjects).where(inArray(fileObjects.key, removable));
    removed = removable.length;
  }
  return { "objects.scanned": keys.length, "objects.removed": removed };
}

export async function sweepExpiredStories(db: Db, now: Date): Promise<Record<string, number>> {
  const expired = await db
    .select({ id: userStories.id })
    .from(userStories)
    .where(lt(userStories.createdAt, new Date(now.getTime() - 30 * 24 * 60 * 60_000)))
    .limit(500);
  if (expired.length === 0) return { "stories.expired": 0 };
  await db.delete(userStories).where(
    inArray(
      userStories.id,
      expired.map((r) => r.id)
    )
  );
  return { "stories.expired": expired.length };
}

/**
 * Lift snoozes whose time is up (7.11).
 *
 * A snooze is a mute with an end date, and this sweep is the end date. It is
 * here, in the job every other expiry lives in, rather than on the client,
 * because the client is not running when the snooze ends: someone snoozes a
 * chat, closes the laptop, and expects it back in the morning. Writing the
 * un-mute on read would make the list depend on who opened the app first, and
 * the push path would keep honouring a mute that the UI had already forgotten.
 *
 * Both columns are cleared together. Leaving `muted_until` behind would make a
 * re-mute look like it had a stale expiry, and leaving `is_muted` behind would
 * keep the chat silent forever — the exact bug this sweep exists to prevent.
 */
export async function sweepExpiredSnoozes(db: Db, now: Date): Promise<Record<string, number>> {
  const due = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.isMuted, true), lte(chatParticipants.mutedUntil, now)))
    .limit(1000);
  if (due.length === 0) return { "snoozes.lifted": 0 };
  await db
    .update(chatParticipants)
    .set({ isMuted: false, mutedUntil: null })
    .where(
      inArray(
        chatParticipants.id,
        due.map((r) => r.id)
      )
    );
  return { "snoozes.lifted": due.length };
}

/* ═══ THE JOB ═══════════════════════════════════════════════════════════════ */

/**
 * The scheduled maintenance job, in one list so the cron endpoint, the CLI and an
 * in-process runner cannot each drift into running a different subset.
 *
 * Order is the contract described at the top: user-visible expiry first, then the
 * prunes that keep request-path queries fast, then the sweeps that talk to
 * external storage last (slowest, and the ones worth retrying alone).
 */
export const CLEANUP_SWEEPS = [
  sweepTimedMedia,
  sweepExpiredSnoozes,
  sweepExpiredStories,
  sweepExpiredTokens,
  sweepExpiredSessions,
  sweepStaleRateBuckets,
  sweepChatEvents,
  sweepNotifiedReminders,
  sweepOldCallHistory,
  sweepExpiredInvites,
  sweepGames,
  sweepLoginEvents,
  sweepLinkPreviews,
  sweepMusicHistory,
  sweepUploadIntents,
  sweepOrphanObjects,
  sweepBlobUsage,
] as const;

/**
 * Replace every Vercel Blob store's estimated byte count with the store's own
 * answer (lib/blob-usage.ts), so the "which store has room" decision at upload
 * time is made from the truth and not from a drifted ledger. Last on purpose:
 * it is the one sweep that talks to the storage API (one `list()` page per
 * 1,000 objects per store), and it must run AFTER the orphan sweep has done
 * its deleting. A deployment with no blob store pays nothing.
 */
async function sweepBlobUsage(db: Db, now: Date): Promise<Record<string, number>> {
  if (!anyBlobStoreConfigured()) return { blob_stores_reconciled: 0 };
  return reconcileBlobStores(db, now);
}

export const CLEANUP_JOB_NAME = "cleanup";

/**
 * Run the maintenance job.
 *
 * `force` skips the lease — used by the CLI and by tests, where "is another run
 * in progress" is not a meaningful question. It is intentionally NOT reachable from
 * the HTTP endpoint, where skipping the lock is exactly how a retry storm turns
 * into a stampede.
 */
export async function runCleanup(db: Db, opts: { force?: boolean } = {}): Promise<JobResult> {
  return runJob(db, CLEANUP_JOB_NAME, [...CLEANUP_SWEEPS], opts);
}

/** See runJob's doc for what a JobResult means; the list of sweeps is CLEANUP_SWEEPS. */
export async function runJob(
  db: Db,
  name: string,
  sweeps: Array<(handle: Db, now: Date) => Promise<Record<string, number>>>,
  opts: { force?: boolean; now?: Date } = {}
): Promise<JobResult> {
  const startedAt = Date.now();
  const claimed = opts.force ? true : await claimLease(db, name, LEASE_MS);
  if (!claimed) {
    return { name, outcome: "skipped-locked", durationMs: Date.now() - startedAt };
  }
  if (opts.force) {
    // A forced run still records itself, so an operator who uses the CLI sees it
    // in the same place the scheduled runs appear. It claims *unconditionally*:
    // the whole point of `force` is to run despite the lease, and a claim that
    // quietly did nothing would leave `total_runs` reporting fewer runs than
    // happened — the one number that answers "is this cron alive".
    await db
      .insert(jobRuns)
      .values({ name, lockedUntil: null, lockedBy: INSTANCE_ID, lastStartedAt: new Date(), totalRuns: 1 })
      .onConflictDoUpdate({
        target: jobRuns.name,
        set: { lockedBy: INSTANCE_ID, lastStartedAt: new Date(), totalRuns: sql`${jobRuns.totalRuns} + 1` },
      });
  }

  const now = opts.now ?? new Date();
  const stats: Record<string, number> = {};
  try {
    for (const sweep of sweeps) {
      const partial = await sweep(db, now);
      for (const [key, value] of Object.entries(partial)) stats[key] = (stats[key] ?? 0) + value;
    }
    await recordRun(db, name, "ran", stats, undefined, startedAt);
    return { name, outcome: "ran", stats, durationMs: Date.now() - startedAt };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordRun(db, name, "failed", stats, message, startedAt);
    // The cause belongs in the log, not the response: a driver error can quote a
    // query, and a query can contain a value.
    increment("job.failed");
    logger.error("job failed", err, { code: "job_failed", job: name });
    return {
      name,
      outcome: "failed",
      stats,
      error: message.replace(/\s+/g, " ").slice(0, 200),
      durationMs: Date.now() - startedAt,
    };
  }
}

/**
 * Read-only view for /api/health and the CLI: when did maintenance last run, and
 * is it failing repeatedly?
 */
export async function jobStatus(
  db: Db
): Promise<Array<{ name: string; lastFinishedAt: string | null; consecutiveFailures: number; totalRuns: number }>> {
  const rows = await db
    .select({
      name: jobRuns.name,
      lastFinishedAt: jobRuns.lastFinishedAt,
      consecutiveFailures: jobRuns.consecutiveFailures,
      totalRuns: jobRuns.totalRuns,
    })
    .from(jobRuns);
  return rows.map((row) => ({
    name: row.name,
    lastFinishedAt: row.lastFinishedAt ? new Date(row.lastFinishedAt).toISOString() : null,
    consecutiveFailures: Number(row.consecutiveFailures) || 0,
    totalRuns: Number(row.totalRuns) || 0,
  }));
}

/**
 * Count the rows a sweep is supposed to converge on — the shape both the verify
 * harness and a post-deploy check need, kept here so the expectations cannot
 * drift from the sweeps themselves.
 */
export async function maintenanceCounts(db: Db, now = new Date()) {
  const [expiredSessions, expiredTokens, events, orphanObjects, pendingUploads] = await Promise.all([
    db.select({ value: sql<number>`count(*)` }).from(sessions).where(lt(sessions.expiresAt, now)),
    db.select({ value: sql<number>`count(*)` }).from(verifications).where(lt(verifications.expiresAt, now)),
    db.select({ value: sql<number>`count(*)` }).from(chatEvents),
    db
      .select({ value: sql<number>`count(*)` })
      .from(fileObjects)
      .where(lt(fileObjects.createdAt, new Date(now.getTime() - ORPHAN_GRACE_MS))),
    db.select({ value: sql<number>`count(*)` }).from(uploadIntents).where(eq(uploadIntents.status, "pending")),
  ]);
  return {
    expiredSessions: Number(expiredSessions[0]?.value ?? 0),
    expiredTokens: Number(expiredTokens[0]?.value ?? 0),
    chatEvents: Number(events[0]?.value ?? 0),
    oldObjects: Number(orphanObjects[0]?.value ?? 0),
    pendingUploads: Number(pendingUploads[0]?.value ?? 0),
  };
}
