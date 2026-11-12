import { and, asc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "./db";
import { chatEvents, chatParticipants } from "@/db/schema";
import { CHAT_EVENT_RETENTION_MS, TYPING_EVENT_RETENTION_MS } from "./constants";
import { logger } from "@/lib/log";

/**
 * Durable chat events — the part of realtime that survives leaving one process.
 *
 * ── WHY A TABLE, WHEN THERE IS ALREADY A BUS ────────────────────────────────
 * lib/realtime.ts is an in-process fan-out: fast, and useless the moment a
 * deployment has more than one instance (every serverless deploy). Two requests
 * that belong to the same conversation are routinely served by different
 * functions, which share no memory, so a publish on one never reaches a stream
 * held by the other. The old code papered over that with an aggregate "did
 * anything change?" poll that could tell a client *that* to refetch but never
 * *what* it missed, so a reconnect refetched everything and a dropped event was
 * indistinguishable from one that never happened.
 *
 * Persisting events lets another instance poll and replay notifications after a
 * disconnect. A local bus hint is intentionally not a cursor advance, so a
 * higher-id local event cannot hide a lower-id event from another instance. The
 * durable poll can repeat a hint and clients must tolerate duplicates.
 *
 * Sequence allocation is not commit order: an unusually delayed transaction can
 * become visible after a higher id was read. Retention is also finite and the
 * event write is separate from the underlying mutation. This is best-effort
 * notification, not an exactly-once log; normal reads and fallback refreshes
 * remain necessary.
 *
 * ── THE COST, STATED HONESTLY ───────────────────────────────────────────────
 * One INSERT per notification, on the write path of sending a message. It is a
 * single indexed insert on a table that is pruned on a schedule, and it replaces
 * a full per-chat refetch storm after every reconnect, so it is cheap in the
 * currency that matters (the HTTP Neon driver bills a round trip per statement).
 * It never runs inside a transaction with the message insert — the driver does
 * not support transactions — so the two can disagree for a moment. That is safe
 * in the only direction that matters: an event without its message row simply
 * makes the client refetch, while a message row without an event would be
 * invisible until the next poll. The read path tolerates both by re-reading the
 * message it was pointed at, which is why `payload` is a latency shortcut and
 * not a source of truth.
 */

/**
 * Frame types worth remembering across instances and reloads.
 *
 * Deliberately identical to RealtimeEventType in lib/realtime.ts (repeated here
 * rather than imported so this module stays importable from a client bundle
 * through the type-only edge). A deletion is a `message-update`, not its own
 * kind: the client re-reads the row either way.
 */
export type DurableEventKind = "message" | "message-update" | "chat" | "typing" | "game" | "music";

/** What a reader gets back: enough to emit a frame verbatim. */
export type ChatEventRow = {
  id: number;
  chatId: string;
  type: DurableEventKind;
  payload: Record<string, unknown>;
};

/**
 * Record one event and return its id (null when the write failed).
 *
 * Failure is not fatal and must not be: this runs after the user's action has
 * already succeeded, so throwing here would turn "your message was sent" into a
 * 500. The DB poll and the client's own refetch remain the safety net.
 */
export async function recordChatEvent(
  db: Db,
  event: { chatId: string; type: DurableEventKind; payload?: Record<string, unknown> }
): Promise<number | null> {
  try {
    const [row] = await db
      .insert(chatEvents)
      .values({
        chatId: event.chatId,
        type: event.type,
        // `payload` must be an object: jsonb rejects a bare string/number in a
        // way that looks like a driver bug, so the shape is enforced here rather
        // than trusted to every caller.
        payload: (event.payload ?? {}) as Record<string, unknown>,
      })
      .returning({ id: chatEvents.id });
    return row?.id ?? null;
  } catch (err) {
    // Missing table (a deployment that has not migrated yet) is the common case,
    // and the one where silence would hide a broken feature — so say it once.
    const message = err instanceof Error ? err.message : String(err);
    if (/does not exist|chat_events/i.test(message)) {
      logger.warn("chat_events is unavailable, so realtime is in-process only — apply the latest migration to restore cross-instance replay", {
                code: "events_table_missing",
              });
    } else {
      logger.warn("failed to record a chat event", { code: "event_unrecorded", reason: message.slice(0, 200) });
    }
    return null;
  }
}

/**
 * Everything a user should see after a cursor, oldest first.
 *
 * ── AUTHORIZATION LIVES IN THE SQL ───────────────────────────────────────────
 * The join on chat_participants is not an optimisation, it is the access check:
 * a cursor can name any id on the platform, so "give me events after N" without
 * the join would be a one-line IDOR over every conversation in the database.
 * Filtering the ids afterwards in JavaScript would be the same mistake with more
 * code — a row leaves this function only if the requester participates in its
 * chat.
 *
 * `limit` bounds one catch-up after a long disconnect; the caller loops from the
 * last id it saw, so a week offline costs a few queries instead of one huge one.
 */
export async function listEventsAfter(
  db: Db,
  userId: string,
  afterId: number,
  limit = 200
): Promise<ChatEventRow[]> {
  const capped = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 200, 1000));
  const rows = await db
    .select({
      id: chatEvents.id,
      chatId: chatEvents.chatId,
      type: chatEvents.type,
      payload: chatEvents.payload,
    })
    .from(chatEvents)
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, chatEvents.chatId))
    .where(and(eq(chatParticipants.userId, userId), gt(chatEvents.id, afterId)))
    .orderBy(asc(chatEvents.id))
    .limit(capped);

  return rows.map((row) => ({
    id: Number(row.id),
    chatId: row.chatId,
    type: row.type as DurableEventKind,
    // jsonb comes back parsed from Postgres and as a string from some drivers
    // (and from PGlite in the harness under some shapes); normalise so the SSE
    // writer never emits `data: "{\"a\":1}"` as a JSON *string*.
    payload: normalisePayload(row.payload),
  }));
}

function normalisePayload(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object") return value as Record<string, unknown>;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      /* fall through */
    }
  }
  return {};
}

/** Ids for a set of chats since a cursor — the narrow query a client may use. */
export async function listEventsAfterForChats(
  db: Db,
  userId: string,
  afterId: number,
  chatIds: string[],
  limit = 200
): Promise<ChatEventRow[]> {
  if (chatIds.length === 0) return [];
  const rows = await db
    .select({
      id: chatEvents.id,
      chatId: chatEvents.chatId,
      type: chatEvents.type,
      payload: chatEvents.payload,
    })
    .from(chatEvents)
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, chatEvents.chatId))
    .where(
      and(
        eq(chatParticipants.userId, userId),
        inArray(chatEvents.chatId, chatIds),
        gt(chatEvents.id, afterId)
      )
    )
    .orderBy(asc(chatEvents.id))
    .limit(Math.max(1, Math.min(limit, 1000)));
  return rows.map((row) => ({
    id: Number(row.id),
    chatId: row.chatId,
    type: row.type as DurableEventKind,
    payload: normalisePayload(row.payload),
  }));
}

/**
 * Delete events nobody will ever resume from.
 *
 * Two windows, because the two kinds of row age differently: a typing event is
 * worthless after a few seconds (it describes a moment, not a fact), while
 * message events stay useful as long as a client might reconnect with a cursor
 * that old — a laptop closed for a day should still catch up.
 *
 * ── WHY BATCHED ─────────────────────────────────────────────────────────────
 * `DELETE … WHERE created_at < cutoff` on a table that has been allowed to grow
 * for a month is one statement that can outlive a serverless function's request
 * budget, and a run that dies halfway is worse than a run that keeps making
 * progress. So each pass deletes at most PRUNE_BATCH_ROWS and the caller loops a
 * bounded number of times; the next cron finishes the job. Idempotent by
 * construction, so a partial pass is not a state to repair.
 *
 * Batching needs a second key beyond the cutoff (many rows share a timestamp),
 * hence `ORDER BY id` — the table's own monotonic primary key is exactly the
 * stable ordering a delete needs.
 */
export const PRUNE_BATCH_ROWS = 500;
export const PRUNE_MAX_BATCHES = 20;

async function deleteBatch(db: Db, where: SQL, limit: number): Promise<number> {
  const rows = await db
    .delete(chatEvents)
    .where(inIdsSubquery(where, limit))
    .returning({ id: chatEvents.id });
  return rows.length;
}

/**
 * `id IN (SELECT id … ORDER BY id LIMIT n)`.
 *
 * Expressed as a subquery rather than drizzle's `.limit()` on the delete, which
 * Postgres does not support.
 */
function inIdsSubquery(where: SQL, limit: number) {
  return sql`${chatEvents.id} in (select ${chatEvents.id} from ${chatEvents} where ${where} order by ${chatEvents.id} limit ${limit})`;
}

export async function pruneChatEventsBatch(
  db: Db,
  now = new Date()
): Promise<{ typing: number; other: number }> {
  const typingCutoff = new Date(now.getTime() - TYPING_EVENT_RETENTION_MS);
  const eventCutoff = new Date(now.getTime() - CHAT_EVENT_RETENTION_MS);
  let typing = 0;
  let other = 0;
  for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
    const n = await deleteBatch(db, sql`${chatEvents.type} = 'typing' and ${chatEvents.createdAt} <= ${typingCutoff}`, PRUNE_BATCH_ROWS);
    typing += n;
    if (n < PRUNE_BATCH_ROWS) break;
  }
  for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
    const n = await deleteBatch(db, sql`${chatEvents.type} <> 'typing' and ${chatEvents.createdAt} <= ${eventCutoff}`, PRUNE_BATCH_ROWS);
    other += n;
    if (n < PRUNE_BATCH_ROWS) break;
  }
  return { typing, other };
}

/** Most recent id in the stream, used as a client's starting cursor. */
export async function latestEventId(db: Db): Promise<number> {
  const [row] = await db.select({ value: sql<number | null>`max(${chatEvents.id})` }).from(chatEvents);
  return Number(row?.value ?? 0) || 0;
}

/**
 * Diagnostics for "why does my client keep catching up".
 *
 * `lastSeenId` is the high-water mark of the events this user is allowed to read;
 * comparing it against the global maximum says whether the stream is being
 * written at all, without exposing anybody else's conversations.
 */
export async function eventStreamStats(
  db: Db,
  userId: string
): Promise<{ maxId: number; lastSeenId: number }> {
  const maxId = await latestEventId(db);
  const [mine] = await db
    .select({ value: sql<number | null>`max(${chatEvents.id})` })
    .from(chatEvents)
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, chatEvents.chatId))
    .where(eq(chatParticipants.userId, userId));
  return { maxId, lastSeenId: Number(mine?.value ?? 0) || 0 };
}
