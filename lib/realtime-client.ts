"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ActivityKind } from "./realtime";
import { mergeMessages, type MessageRow } from "./chat-format";

/**
 * Browser side of realtime: ONE EventSource for the whole tab.
 *
 * Deliberately a module singleton rather than a hook-owned connection. Browsers
 * cap concurrent connections per origin (6 on HTTP/1.1), and a stream is
 * long-lived — one per component, or one per open chat, would starve ordinary
 * fetches and eventually deadlock the app. Every consumer therefore shares this
 * connection and the hooks below only read its state.
 *
 * The stream carries notifications, not data: a frame says "chat X changed" and
 * the app refetches through the normal authorized endpoints. That means a
 * dropped or duplicated event can only cost a redundant request, never a wrong
 * or leaked message.
 */

/** Frame payload as sent by app/api/events/route.ts (audience stripped). */
type RealtimeFrame = {
  type: "message" | "message-update" | "chat" | "typing";
  /** null on the cross-instance fallback tick, which knows only "something". */
  chatId: string | null;
  at: number;
  /** Typing/recording only: who, and whether they started or stopped. */
  actorId?: string;
  actorName?: string | null;
  active?: boolean;
  /** typing | recording — defaults to typing for older frames. */
  kind?: ActivityKind;
  /** Optional message snapshot so the thread can paint without a refetch. */
  message?: unknown;
};

type Listener = (frame: RealtimeFrame) => void;

let source: EventSource | null = null;
let refCount = 0;
let connected = false;
const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();

function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  for (const l of statusListeners) l();
}

function emit(frame: RealtimeFrame) {
  for (const l of listeners) l(frame);
}

function parse(raw: string, fallbackType: RealtimeFrame["type"]): RealtimeFrame | null {
  try {
    const data = JSON.parse(raw) as Partial<RealtimeFrame>;
    return {
      type: (data.type as RealtimeFrame["type"]) ?? fallbackType,
      chatId: typeof data.chatId === "string" ? data.chatId : null,
      at: typeof data.at === "number" ? data.at : Date.now(),
      actorId: typeof data.actorId === "string" ? data.actorId : undefined,
      actorName: typeof data.actorName === "string" ? data.actorName : null,
      active: data.active === true,
      kind: data.kind === "recording" ? "recording" : "typing",
      message: data.message && typeof data.message === "object" ? data.message : undefined,
    };
  } catch {
    return null;
  }
}

function open() {
  if (source || typeof window === "undefined" || typeof EventSource === "undefined") return;

  // Relative URL on purpose: the browser is not the server, so it must reach the
  // stream through whatever origin/proxy served the page.
  const es = new EventSource("/api/events");
  source = es;

  // "ready" is sent by the server as soon as the stream is established. We wait
  // for it rather than trusting onopen, which can fire for a response that a
  // proxy will then buffer forever — if frames cannot get through we would
  // rather stay in fallback polling than believe we are live.
  es.addEventListener("ready", () => setConnected(true));

  for (const type of ["message", "message-update", "chat", "typing"] as const) {
    es.addEventListener(type, (ev) => {
      const frame = parse((ev as MessageEvent<string>).data, type);
      if (frame) emit(frame);
    });
  }

  es.onerror = () => {
    // EventSource reconnects on its own (honouring the server's `retry:`); we
    // only need to fall back to fast polling until "ready" arrives again.
    setConnected(false);
  };
}

function close() {
  source?.close();
  source = null;
  setConnected(false);
}

/**
 * Register interest in the stream. Opens it on the first caller and closes it
 * when the last one leaves. Returns an unsubscribe function.
 */
export function subscribeRealtime(listener: Listener): () => void {
  listeners.add(listener);
  refCount += 1;
  open();
  return () => {
    listeners.delete(listener);
    refCount -= 1;
    if (refCount <= 0) {
      refCount = 0;
      close();
    }
  };
}

/**
 * Whether the stream is currently delivering.
 *
 * Consumed by the query hooks to choose between fast fallback polling and slow
 * reconcile polling. useSyncExternalStore keeps that decision consistent across
 * every component in the same render pass; the server snapshot is `false` so SSR
 * always renders the polling configuration and hydration cannot mismatch.
 */
export function useRealtimeStatus(): boolean {
  return useSyncExternalStore(
    (cb) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    () => connected,
    () => false
  );
}

/**
 * Mount the stream and translate frames into cache invalidations.
 *
 * Call once, high in the authenticated tree. Invalidation (rather than writing
 * server data straight into the cache) is what keeps this safe and simple: the
 * refetch goes through the same endpoints, with the same auth, and TanStack
 * Query dedupes bursts for us — so ten reactions in a second cost one request.
 */
function isMessageRow(value: unknown): value is MessageRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.chatId === "string" &&
    typeof row.createdAt === "string" &&
    typeof row.senderId === "string"
  );
}

export function useRealtimeSync(queryClient: QueryClient) {
  useEffect(() => {
    return subscribeRealtime((frame) => {
      // Typing is ephemeral UI state, not cached data — useTypingIndicator
      // consumes it directly. Invalidating queries for a keystroke would put the
      // chat list on a refetch loop while someone writes a long message.
      if (frame.type === "typing") return;

      // Instant path: splice the snapshot into any thread already in the cache
      // so the bubble appears without waiting for a refetch. Never CREATE a
      // cache entry here — a one-message cache would make the next open of that
      // chat cursor-poll from the new row and skip the rest of the history.
      if (
        (frame.type === "message" || frame.type === "message-update") &&
        frame.chatId &&
        isMessageRow(frame.message)
      ) {
        const incoming = frame.message;
        queryClient.setQueryData<MessageRow[]>(["messages", frame.chatId], (prev) => {
          if (!prev) return prev;
          return mergeMessages(prev, [incoming]);
        });
      }

      // The chat list reflects every kind of change: new message previews,
      // unread counts, membership, titles.
      void queryClient.invalidateQueries({ queryKey: ["chats"] });

      if (frame.chatId) {
        // Still refetch when we didn't get a snapshot (edits from older
        // publishers, or a chat-level event). With a snapshot the thread is
        // already current; a background reconcile is enough.
        if (!isMessageRow(frame.message)) {
          void queryClient.invalidateQueries({ queryKey: ["messages", frame.chatId] });
        }
      } else {
        // Fallback tick: we know something changed but not where. Refresh only
        // the threads already in the cache, and only those being observed, so
        // this cannot fan out into a request per chat ever opened.
        void queryClient.invalidateQueries({
          queryKey: ["messages"],
          refetchType: "active",
        });
      }
    });
  }, [queryClient]);
}
