import { db } from "@/lib/db";
import { activityFingerprint } from "@/lib/queries";
import { requireUnlockedUser } from "@/lib/api";
import { formatSseFrame, subscribe, type RealtimeEvent } from "@/lib/realtime";
import {
  SSE_DB_TICK_MS,
  SSE_HEARTBEAT_MS,
  SSE_MAX_STREAM_MS,
} from "@/lib/constants";

/**
 * GET /api/events — one authenticated Server-Sent Events stream per client.
 *
 * The stream is a *notification* channel, never a data channel: frames say only
 * "chat X changed", and the browser then refetches through the same authorized
 * REST endpoints it already used while polling. That keeps every existing
 * authorization check on the read path and means a stream can never leak content.
 *
 * Two sources feed it (see lib/realtime.ts for the full rationale):
 *   • the in-process bus — instant, covers same-instance sender/recipient pairs;
 *   • a periodic activity fingerprint query — covers different instances, which
 *     share no memory, and self-heals anything the bus missed.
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

export async function GET(req: Request) {
  // Same gate as every other chat surface: authenticated AND past two-step.
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const userId = gate.user.id;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      // Cleanup must be idempotent: it can be reached from client disconnect,
      // the lifetime cap, or a write failure, and doing it twice would throw.
      const timers: ReturnType<typeof setInterval>[] = [];
      let unsubscribe: () => void = () => {};

      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // The peer vanished between our check and the write.
          shutdown();
        }
      };

      function shutdown() {
        if (closed) return;
        closed = true;
        unsubscribe();
        for (const t of timers) clearInterval(t);
        try {
          controller.close();
        } catch {
          // Already closed by the runtime.
        }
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
      send(`event: ready\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);

      // 1. Fast path: same-instance publishes.
      unsubscribe = subscribe(userId, (event: RealtimeEvent) => {
        send(formatSseFrame(event));
      });

      // 2. Safety net: detect changes produced by other instances. Only a change
      //    in the fingerprint emits a frame, so an idle client costs one cheap
      //    indexed query per tick and no traffic.
      let fingerprint = await activityFingerprint(db, userId).catch(() => null);
      timers.push(
        setInterval(async () => {
          if (closed) return;
          try {
            const next = await activityFingerprint(db, userId);
            if (
              fingerprint &&
              (next.latest !== fingerprint.latest || next.chats !== fingerprint.chats)
            ) {
              send(
                `event: chat\ndata: ${JSON.stringify({
                  type: "chat",
                  chatId: null,
                  at: Date.now(),
                })}\n\n`
              );
            }
            fingerprint = next;
          } catch {
            // A transient DB error must not tear the stream down; the bus still
            // works and the next tick retries.
          }
        }, SSE_DB_TICK_MS)
      );

      // 3. Keep-alive comment. Proxies (and the preview proxy in particular)
      //    drop idle connections; a comment line is ignored by EventSource.
      timers.push(
        setInterval(() => {
          send(`: keep-alive\n\n`);
        }, SSE_HEARTBEAT_MS)
      );

      // 4. Close before the platform's function timeout can kill us mid-frame.
      const lifetime = setTimeout(shutdown, SSE_MAX_STREAM_MS);
      // setTimeout is not in `timers` (that array is cleared as intervals), so
      // clear it explicitly when the client leaves.
      req.signal.addEventListener("abort", () => {
        clearTimeout(lifetime);
        shutdown();
      });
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
    },
  });
}
