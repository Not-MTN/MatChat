import { db } from "@/lib/db";
import { increment } from "@/lib/log";
import { activityFingerprint } from "@/lib/queries";
import { activeSessionExists } from "@/lib/moderation";
import { requireSession, requireUnlockedUser } from "@/lib/api";
import { formatSseFrame, subscribe, type RealtimeEvent } from "@/lib/realtime";
import { latestEventId, listEventsAfter, type ChatEventRow } from "@/lib/events";
import {
  SCHEDULED_FLUSH_TICK_MS,
  SSE_DB_TICK_MS,
  SSE_HEARTBEAT_MS,
  SSE_MAX_STREAM_MS,
  SSE_REPLAY_PAGE,
} from "@/lib/constants";
import { flushDueScheduled } from "@/lib/scheduled";

/**
 * GET /api/events — one authenticated Server-Sent Events stream per client,
 * resumable from a cursor.
 *
 * ── THE CONTRACT ────────────────────────────────────────────────────────────
 * The stream is a *notification* channel, never a data channel: a frame names a
 * chat (and may carry the row that changed as a latency shortcut), and the browser
 * then reads through the same authorized REST endpoints it already used. So a
 * stream can never disclose content its reader may not fetch, and nothing here
 * needs a second authorization model — except the replay below, which is
 * authorized by joining chat_participants inside the query (see lib/events.ts).
 *
 * ── THREE SOURCES, ONE CURSOR ────────────────────────────────────────────────
 *   1. Replay on connect. `Last-Event-ID` (sent by EventSource itself after we
 *      emit `id:` lines) or `?after=` asks the database for everything this user
 *      may see since that id, oldest first. This is what makes a disconnect
 *       *recoverable* rather than merely retried: events produced while the
 *      client was gone arrive in order instead of being silently skipped.
 *   2. The in-process bus — instant same-instance hints, without advancing the
 *      durable cursor. The corresponding durable event may arrive again; clients
 *      treat notifications as idempotent hints and re-read authorized state.
 *   3. A poll of the event table (cross-instance publishes) plus the old
 *      activity fingerprint (changes that never produced an event at all). Both
 *      are safety nets, so they may be slow.
 *
 * ── WHY A FRESH CONNECTION DOES NOT REPLAY ──────────────────────────────────
 * No cursor means "start from the newest id", not "from the beginning": the
 * client has just fetched its chats over HTTP, so replaying history would be a
 * second copy of data it already has. A reconnect *does* carry a cursor, which is
 * exactly when replay is the difference between catching up and refetching.
 *
 * Node runtime, not Edge: the bus is a per-process singleton and the DB handle
 * (including the demo PGlite one) is Node-only.
 */
export const runtime = "nodejs";
/** Streaming must not be collapsed into a cached static response. */
export const dynamic = "force-dynamic";
/**
 * Serverless platforms cap function duration. Rather than be killed mid-frame,
 * the stream closes itself politely just under its own budget and the browser's
 * EventSource reconnects — see SSE_MAX_STREAM_MS.
 */
export const maxDuration = 300;

/** A cursor is a non-negative integer or nothing; garbage must not throw. */
function parseCursor(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null;
  return value;
}

export async function GET(req: Request) {
  // Same gate as every other chat surface: authenticated AND past two-step.
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const userId = gate.user.id;
  const session = await requireSession(req);
  if (!session.user || session.user.id !== userId || !session.token) return new Response(null, { status: 401 });
  const sessionToken = session.token;

  const url = new URL(req.url);
  // `Last-Event-ID` wins: it is the browser's own resume token, present on every
  // reconnect after the first. `?after=` is the explicit form, used by clients
  // that rebuilt the stream (a new tab, a manual reload) and kept the id in
  // memory instead.
  const requested = parseCursor(req.headers.get("last-event-id")) ?? parseCursor(url.searchParams.get("after"));

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      // Cleanup must be idempotent: it can be reached from client disconnect,
      // the lifetime cap, or a write failure, and doing it twice would throw.
      const timers: ReturnType<typeof setInterval>[] = [];
      let unsubscribe: () => void = () => {};
      let lifetime: ReturnType<typeof setTimeout> | null = null;

      // A stream outlives its initial authorization. Recheck the session and
      // account immediately before each frame, including in-process fan-out;
      // one ordered queue prevents slow DB checks from reordering frames. Fail
      // closed on DB error and bound backlog rather than leaking a stale stream.
      let sends = Promise.resolve();
      let pendingSends = 0;
      const send = (chunk: string) => {
        if (closed) return;
        if (++pendingSends > 200) { shutdown(); return; }
        sends = sends.then(async () => {
          try {
            if (closed) return;
            if (!(await activeSessionExists(db, userId, sessionToken))) { shutdown(); return; }
            if (!closed) controller.enqueue(encoder.encode(chunk));
          } catch { shutdown(); }
          finally { pendingSends--; }
        });
      };

      function shutdown() {
        if (closed) return;
        closed = true;
        unsubscribe();
        req.signal.removeEventListener("abort", shutdown);
        if (lifetime !== null) clearTimeout(lifetime);
        for (const t of timers) clearInterval(t);
        try {
          controller.close();
        } catch {
          // Already closed by the runtime.
        }
      }

      // A disconnect can happen while the initial database queries are pending.
      // Register immediately, not after those awaits, so no subscriber or timer
      // survives a stream that the client has already abandoned.
      req.signal.addEventListener("abort", shutdown, { once: true });
      if (req.signal.aborted) { shutdown(); return; }

      /*
       * The cursor is per-connection state, so a slow client and a fast one never
       * share a position. `advance` rejects durable rows at or below the current
       * position. The bus does not advance it: replay and the serialized database
       * poll are the only sources of durable cursor progress.
       */
      let cursor = 0;
      let cursorReady: Promise<void> | null = null;

      function advance(id: number | undefined): boolean {
        if (typeof id !== "number" || !Number.isFinite(id)) return true; // un-cursored event: always deliver
        if (id <= cursor) return false;
        cursor = id;
        return true;
      }

      function emitEvent(event: RealtimeEvent): void {
        if (!advance(event.id)) return;
        send(formatSseFrame(event));
      }

      function emitRow(row: ChatEventRow, opts: { skipTyping?: boolean } = {}): void {
        // A typing indicator is a claim about the last couple of seconds. On
        // replay it is almost always a lie — so a reconnect (and only a reconnect)
        // drops those rows and waits for the live ones.
        if (opts.skipTyping && row.type === "typing") {
          if (advance(row.id)) send(`id: ${row.id}\nevent: cursor\ndata: {}\n\n`);
          return;
        }
        /*
         * Never echo a typist their own signal.
         *
         * A durable typing row is written so the indicator survives across
         * instances, and this stream fans it out to every participant of the
         * chat — which includes the person who wrote it. The live in-memory
         * fan-out builds an `audience` that excludes the actor; this path had
         * no such check, so your own keystrokes came back at you and, in a
         * direct chat, rendered as a nameless "is typing…" that looked exactly
         * like somebody else typing while they were offline. The client filters
         * self as well (lib/use-typing.ts); not sending the frame at all is the
         * cheaper half of the same guarantee.
         */
        if (row.type === "typing" && String(row.payload.actorId ?? "") === userId) {
          if (advance(row.id)) send(`id: ${row.id}\nevent: cursor\ndata: {}\n\n`);
          return;
        }
        const event: RealtimeEvent = {
          type: row.type,
          chatId: row.chatId,
          audience: [userId],
          at: Date.now(),
          id: row.id,
          ...(row.type === "typing"
            ? {
                actorId: String(row.payload.actorId ?? ""),
                actorName: (row.payload.actorName as string | null | undefined) ?? null,
                active: row.payload.active !== false,
                kind: (row.payload.kind as "typing" | "recording") ?? "typing",
              }
            : {}),
          // A game frame is the one durable kind whose payload is a pointer:
          // replay carries the id so the board refetches, never the board.
          ...(row.type === "game" && typeof row.payload.gameId === "string"
            ? { gameId: row.payload.gameId }
            : {}),
          ...(row.payload.message !== undefined ? { message: row.payload.message } : {}),
        };
        increment("events.replayed");
        emitEvent(event);
      }

      // Tell EventSource how long to wait before reconnecting, then confirm the
      // stream is live so the client can stand its polling down immediately.
      //
      // The padding comment is load-bearing: many proxies (nginx, the preview
      // host, CDNs) buffer the first few kilobytes of a response. Without it
      // the `ready` frame sits in a buffer, the client never marks itself live,
      // and typing/messages wait on the slow poll. A comment line is ignored
      // by EventSource.
      send(`: ${" ".repeat(2048)}\n\n`);
      send(`retry: 1500\n\n`);

      // Establish the starting position *before* subscribing, so a publish that
      // lands during the replay is not delivered twice out of order.
      try {
        cursorReady = (async () => {
          const start = await latestEventId(db);
          // A reconnect starts at its own cursor; a fresh stream starts at the
          // latest row. Keep the high-water mark separate from the resume point,
          // otherwise requested < start is impossible and replay never runs.
          cursor = requested ?? start;
          send(`event: ready\ndata: ${JSON.stringify({ at: Date.now(), cursor })}\n\n`);
          if (requested !== null && requested < start) {
            // Replay page by page: a client that was away for a day gets its
            // events, in order, without one unbounded query.
            let from = requested;
            for (let page = 0; page < 10; page++) {
              const rows = await listEventsAfter(db, userId, from, SSE_REPLAY_PAGE);
              for (const row of rows) {
                emitRow(row, { skipTyping: true });
                from = row.id;
              }
              if (rows.length < SSE_REPLAY_PAGE) break;
            }
          }
        })().catch(() => { shutdown(); });
      } catch {
        shutdown();
      }

      // 1. Fast path: same-instance publishes are hints, not cursor advances.
      // Another instance may already have written a lower-id event that this
      // stream has not polled yet. Advancing directly to this event's id would
      // permanently skip it. The durable poll sends the authoritative frame
      // later; consumers must tolerate a duplicate notification.
      unsubscribe = subscribe(userId, (event: RealtimeEvent) => {
        void cursorReady?.then(() => {
          if (!closed) send(formatSseFrame(event, { transient: true }));
        });
      });

      /*
       * 2. Cross-instance path: read our own events since the cursor.
       *
       * This is the whole reason the event table exists. A publish that happened
       * on another function instance never touched this process's bus, and a
       * poll of *this table* — not of "did anything change" — means the client
       * receives the actual event with its id, so it can order, dedupe and
       * continue from there instead of refetching.
       *
       * Note it is scoped by userId inside the query, so a leaked or guessed
       * cursor cannot be used to read another conversation: rows the requester is
       * not a participant of are never returned.
       */
      let pollInFlight = false;
      timers.push(
        setInterval(async () => {
          if (closed || pollInFlight) return;
          pollInFlight = true;
          try {
            await cursorReady;
            if (closed) return;
            const rows = await listEventsAfter(db, userId, cursor, SSE_REPLAY_PAGE);
            for (const row of rows) emitRow(row);
          } catch {
            // A transient DB error must not tear the stream down; the bus still
            // works and the next tick retries.
          } finally {
            pollInFlight = false;
          }
        }, SSE_DB_TICK_MS)
      );

      // 3. Last resort: the activity fingerprint. It catches writes that never
      //    produced an event row at all (a backfill, a script, a code path added
      //    later without notifyChat). It can only say "something changed", which
      //    is exactly what a safety net should be able to say.
      let fingerprint = await activityFingerprint(db, userId).catch(() => null);
      if (closed) return;
      timers.push(
        setInterval(async () => {
          if (closed) return;
          try {
            const next = await activityFingerprint(db, userId);
            if (fingerprint && (next.latest !== fingerprint.latest || next.chats !== fingerprint.chats)) {
              send(
                `event: chat\ndata: ${JSON.stringify({ type: "chat", chatId: null, at: Date.now(), transient: true })}\n\n`
              );
            }
            fingerprint = next;
          } catch {
            /* as above */
          }
        }, SSE_DB_TICK_MS * 4)
      );

      /*
       * 4. Deliver scheduled messages whose time has come.
       *
       * This is what makes "send at 09:00" true on a deployment that has no
       * scheduler: Vercel Hobby refuses a sub-daily cron at deploy time, so
       * nothing outside the app is going to call /api/cron/scheduled. An open
       * stream is a running function with a live database handle, which is the
       * one place a serverless deployment can reliably do work on a timer.
       *
       * It is not the only trigger — instrumentation.ts runs the same flush on a
       * timer for hosts that keep a process alive, and the HTTP endpoint and CLI
       * still exist for a real scheduler — and every path shares the same
       * database lease, so overlapping triggers deliver a message once.
       *
       * Nothing about the caller's identity is used: the flush delivers
       * EVERYBODY's due rows and re-checks each sender's permission at send time
       * (lib/scheduled.ts). Being connected buys the queue a chance to run, not
       * anybody a message.
       */
      timers.push(
        setInterval(() => {
          if (closed) return;
          void flushDueScheduled(db).catch(() => {
            /* the next tick retries; the flush never throws by contract */
          });
        }, SCHEDULED_FLUSH_TICK_MS)
      );

      // 5. Keep-alive comment. Proxies (and the preview proxy in particular)
      //    drop idle connections; a comment line is ignored by EventSource.
      timers.push(
        setInterval(() => {
          send(`: keep-alive\n\n`);
        }, SSE_HEARTBEAT_MS)
      );

      // 6. Close before the platform's function timeout can kill us mid-frame.
      lifetime = setTimeout(shutdown, SSE_MAX_STREAM_MS);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // Never cache a stream, and disable nginx-style proxy buffering, which
      // would hold frames back until the connection ends. `identity` stops
      // gzip/brotli from buffering the whole response before the first byte.
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Content-Encoding": "identity",
      // Tells the client which header to send back on reconnect. EventSource does
      // this automatically; the note is for hand-rolled clients.
      "Accept-Ranges": "none",
    },
  });
}
