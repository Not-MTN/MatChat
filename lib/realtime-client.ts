"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ActivityKind } from "./realtime";
import { mergeMessages, type MessageRow, type ThreadPage } from "./chat-format";
import { decryptSecretRow } from "./secret-chat";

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
  type: "message" | "message-update" | "chat" | "typing" | "game" | "music";
  /** null on the cross-instance fallback tick, which knows only "something". */
  chatId: string | null;
  at: number;
  /** Game frames only: the session that changed. A pointer — the board is refetched. */
  gameId?: string;
  /** Typing/recording only: who, and whether they started or stopped. */
  actorId?: string;
  actorName?: string | null;
  active?: boolean;
  /** typing | recording — defaults to typing for older frames. */
  kind?: ActivityKind;
  /** Optional message snapshot so the thread can paint without a refetch. */
  message?: unknown;
  /** Position in the durable event stream, from the SSE `id:` line. */
  streamId?: number;
};

type Listener = (frame: RealtimeFrame) => void;

/*
 * Resume cursor.
 *
 * EventSource already survives a dropped connection by itself: the server emits
 * `id:` on every frame, the browser remembers it, and the reconnect sends
 * `Last-Event-ID` so the server replays the gap. Nothing is needed here for that
 * case.
 *
 * What the browser does NOT do is survive a *reload* — a page refresh, a crash,
 * a phone locking and killing the tab. Without help the app comes back, refetches
 * every chat from scratch and has no idea whether it missed anything while it was
 * gone. So the last id is mirrored into sessionStorage: cheap, per-tab, cleared
 * with the session (an event id from another day is not worth replaying, and a
 * stale cursor is worse than a fresh one), and it turns the first request of a
 * reload into "give me what I missed" instead of "give me everything".
 */
const CURSOR_KEY = "matchat:realtime:cursor";

function readCursor(): number | null {
  try {
    const raw = sessionStorage.getItem(CURSOR_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    // Private mode / storage disabled: realtime works without a cursor.
    return null;
  }
}

function writeCursor(id: number | undefined): void {
  if (typeof id !== "number" || !Number.isFinite(id) || id <= 0) return;
  try {
    sessionStorage.setItem(CURSOR_KEY, String(id));
  } catch {
    /* as above */
  }
}

let source: EventSource | null = null;
let refCount = 0;
let connected = false;
/** Highest id seen this page life — mirrored to sessionStorage as the cursor. */
let lastEventId = 0;
const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();

/*
 * Reopening a stream the browser has given up on.
 *
 * EventSource reconnects by itself after a DROPPED connection (a network blip,
 * the server ending the response at SSE_MAX_STREAM_MS). It does NOT reconnect
 * after a REFUSED one: any answer that is not a 200 `text/event-stream` — a 401
 * because the request raced a sign-in, a 502/503 from a proxy during a deploy, a
 * 429 — moves it to CLOSED for good, and `onerror` is the only notice.
 *
 * Nothing used to act on that, so one bad response cost the tab its realtime
 * until the next full page load. Every query stayed on its fast fallback
 * interval — roughly twenty times the request rate of a live tab — with nothing
 * on screen to say so. The common way in was signing in: the stream was opened
 * on the login page, answered 401, and was never asked for again.
 *
 * So a closed source is replaced: after a capped, jittered backoff, or at once
 * when the tab becomes visible again or the network returns. It is a one-shot
 * timer, not a tick — a stream that is open (or connecting) never has one
 * pending, and a hidden tab does not retry at all until it is looked at.
 */
/** `EventSource.CLOSED`. A literal, because a test double has no statics. */
const SOURCE_CLOSED = 2;
const REOPEN_BASE_MS = 1_000;
const REOPEN_MAX_MS = 30_000;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;
let reopenAttempt = 0;

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function cancelReopen() {
  if (reopenTimer === null) return;
  clearTimeout(reopenTimer);
  reopenTimer = null;
}

/** Replace a closed source now, if anybody is still listening. */
function reopenNow() {
  if (refCount <= 0 || source) return;
  cancelReopen();
  open();
}

function scheduleReopen() {
  if (reopenTimer !== null || refCount <= 0) return;
  const ceiling = Math.min(REOPEN_MAX_MS, REOPEN_BASE_MS * 2 ** reopenAttempt);
  reopenAttempt += 1;
  // Jitter over the upper half of the window: tabs that lost the same server at
  // the same moment must not all come back in the same millisecond.
  const delay = ceiling / 2 + Math.random() * (ceiling / 2);
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    // Nobody is looking: wait for `visibilitychange` instead of retrying in the
    // background on behalf of a tab that may never be opened again.
    if (tabHidden()) return;
    reopenNow();
  }, delay);
}

/** The tab was brought back, or the network returned: do not wait out a backoff. */
function onWake() {
  if (!tabHidden()) reopenNow();
}

function watchForWake() {
  if (typeof window === "undefined") return;
  window.addEventListener("online", onWake);
  document.addEventListener("visibilitychange", onWake);
}

function stopWatchingForWake() {
  if (typeof window === "undefined") return;
  window.removeEventListener("online", onWake);
  document.removeEventListener("visibilitychange", onWake);
}

function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  for (const l of statusListeners) l();
}

function emit(frame: RealtimeFrame) {
  for (const l of listeners) l(frame);
}

function parse(raw: string, fallbackType: RealtimeFrame["type"], lastEventId?: string): RealtimeFrame | null {
  try {
    const data = JSON.parse(raw) as Partial<RealtimeFrame> & { transient?: boolean };
    // `ev.lastEventId` is the SSE `id:` line, which is where the cursor actually
    // lives (the frame body deliberately does not duplicate it).
    const streamId = Number(lastEventId);
    return {
      streamId: data.transient !== true && Number.isInteger(streamId) && streamId > 0 ? streamId : undefined,
      type: (data.type as RealtimeFrame["type"]) ?? fallbackType,
      chatId: typeof data.chatId === "string" ? data.chatId : null,
      at: typeof data.at === "number" ? data.at : Date.now(),
      actorId: typeof data.actorId === "string" ? data.actorId : undefined,
      actorName: typeof data.actorName === "string" ? data.actorName : null,
      active: data.active === true,
      kind: data.kind === "recording" ? "recording" : "typing",
      message: data.message && typeof data.message === "object" ? data.message : undefined,
      gameId: typeof data.gameId === "string" ? data.gameId : undefined,
    };
  } catch {
    return null;
  }
}

function open() {
  if (source || typeof window === "undefined" || typeof EventSource === "undefined") return;

  // Relative URL on purpose: the browser is not the server, so it must reach the
  // stream through whatever origin/proxy served the page.
  const cursor = lastEventId || readCursor() || 0;
  const es = new EventSource(cursor > 0 ? `/api/events?after=${cursor}` : "/api/events");
  source = es;

  // "ready" is sent by the server as soon as the stream is established. We wait
  // for it rather than trusting onopen, which can fire for a response that a
  // proxy will then buffer forever — if frames cannot get through we would
  // rather stay in fallback polling than believe we are live.
  es.addEventListener("ready", () => {
    reopenAttempt = 0;
    setConnected(true);
  });
  // Filtered typing events still advance the server's durable scan. Preserve
  // that checkpoint across page reloads without notifying application listeners.
  es.addEventListener("cursor", (ev) => {
    const id = Number((ev as MessageEvent).lastEventId);
    if (Number.isInteger(id) && id > lastEventId) {
      lastEventId = id;
      writeCursor(id);
    }
  });

  for (const type of ["message", "message-update", "music", "chat", "typing", "game"] as const) {
    es.addEventListener(type, (ev) => {
      const event = ev as MessageEvent<string> & { lastEventId?: string };
      const frame = parse(event.data, type, event.lastEventId);
      if (!frame) return;
      // Monotonic on purpose: a frame whose id is not ahead of the cursor is a
      // replay of something already applied (the server dedupes too — this is the
      // cheap half of that, done before the work reaches the query cache).
      if (frame.streamId !== undefined) {
        if (frame.streamId <= lastEventId) return;
        lastEventId = frame.streamId;
        writeCursor(frame.streamId);
      }
      emit(frame);
    });
  }

  es.onerror = () => {
    // Fall back to fast polling until "ready" arrives again.
    setConnected(false);
    // A dropped connection is still CONNECTING here and the browser retries it
    // on its own (honouring the server's `retry:`). A refused one is CLOSED and
    // will never be retried — see "Reopening a stream" above.
    if (source === es && es.readyState === SOURCE_CLOSED) {
      es.close();
      source = null;
      scheduleReopen();
    }
  };
}

function close() {
  cancelReopen();
  reopenAttempt = 0;
  stopWatchingForWake();
  source?.close();
  source = null;
  setConnected(false);
  // The cursor SURVIVES a close: `close()` runs when the last component
  // unsubscribes (sign-out, unmount), and a component re-mounting moments later
  // must not re-read a gap it already knows about. It is reset on sign-out by the
  // caller clearing session storage.
}

/** Forget the resume position (sign-out): a new account has a different stream. */
export function resetRealtimeCursor(): void {
  lastEventId = 0;
  try {
    sessionStorage.removeItem(CURSOR_KEY);
  } catch {
    /* nothing to reset if storage is unavailable */
  }
}

/**
 * Register interest in the stream. Opens it on the first caller and closes it
 * when the last one leaves. Returns an unsubscribe function.
 */
export function subscribeRealtime(listener: Listener): () => void {
  listeners.add(listener);
  refCount += 1;
  if (refCount === 1) watchForWake();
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
  return useSyncExternalStore(onRealtimeStatusChange, isRealtimeLive, () => false);
}

/** The same answer for code that is not a component (lib/use-typing.ts). */
export function isRealtimeLive(): boolean {
  return connected;
}

/** Be told when the stream starts or stops delivering. Returns the unsubscribe. */
export function onRealtimeStatusChange(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

/**
 * Mount the stream and translate frames into cache invalidations.
 *
 * Call once, high in the authenticated tree (components/AppSessionBridge.tsx).
 * NOT in the root providers: those also wrap the login screen, where there is
 * no session and the stream can only be refused. Invalidation (rather than writing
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
  const streamConnected = useRealtimeStatus();
  useEffect(() => {
    if (!streamConnected) return;
    // Replay may be truncated after a long absence. Reconcile mounted games
    // on connection, not on a timer, through their authorized endpoints.
    void queryClient.invalidateQueries({ queryKey: ["game"] });
    void queryClient.invalidateQueries({ queryKey: ["games"] });
  }, [queryClient, streamConnected]);
  useEffect(() => {
    return subscribeRealtime((frame) => {
      // Typing is ephemeral UI state, not cached data — useTypingIndicator
      // consumes it directly. Invalidating queries for a keystroke would put the
      // chat list on a refetch loop while someone writes a long message.
      if (frame.type === "typing") return;
      if (frame.type === "music") return;

      /*
       * A game frame invalidates the game and NOTHING else — in particular not
       * ["messages"]. A move changes no message row; the transcript card is
       * live through its own ["game", id] query, so splicing the thread on
       * every move would refetch up to 50 messages 40 times a chess game to
       * repaint one card. The ["games"] prefix touches only mounted hub lists,
       * which is the whole point of a prefix key (the ["poll"] precedent).
       */
      if (frame.type === "game") {
        if (frame.gameId) {
          void queryClient.invalidateQueries({ queryKey: ["game", frame.gameId] });
        }
        void queryClient.invalidateQueries({ queryKey: ["games"] });
        return;
      }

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
        // A secret-chat snapshot is ciphertext on the wire; decrypt it before
        // it joins the cache, so the bubble paints without waiting for the next
        // poll. No-op for ordinary rows, so the path is shared.
        void decryptSecretRow(frame.chatId, incoming).then((decrypted) => {
          if (decrypted.parentMessageId) {
            // A reply belongs to its thread, not to the chat line: the line is roots
            // only, so merging this row in would paint a bubble for the sender that
            // nobody else's client will ever show, and drop it again on the next
            // poll. The thread page gets it, and only if the panel is open with that
            // page cached — a closed panel fetches fresh when it opens.
            queryClient.setQueryData<ThreadPage>(
              ["thread", frame.chatId, decrypted.parentMessageId, ""],
              (prev) =>
                prev
                  ? {
                      ...prev,
                      replies: mergeMessages(prev.replies, [decrypted]),
                      // The total is the server's number; a locally-inserted reply
                      // would be a lie by one the moment the page is refetched, so the
                      // count is only advanced when this row is genuinely new.
                      total: prev.replies.some((m) => m.id === decrypted.id)
                        ? prev.total
                        : prev.total + 1,
                    }
                  : prev
            );
          } else {
            queryClient.setQueryData<MessageRow[]>(["messages", frame.chatId], (prev) => {
              if (!prev) return prev;
              return mergeMessages(prev, [decrypted]);
            });
          }
        });
      }

      // The chat list reflects every kind of change: new message previews,
      // unread counts, membership, titles.
      void queryClient.invalidateQueries({ queryKey: ["chats"] });

      // A poll's tally is its own query (see chatKeys.poll), so a ballot never
      // invalidates a thread page — and a frame that says "a message in this chat
      // changed" therefore has to say it here as well. Prefix invalidation touches
      // only the polls with a mounted bubble, which is the whole point of the key.
      void queryClient.invalidateQueries({ queryKey: ["poll"] });

      if (frame.chatId) {
        // Still refetch when we didn't get a snapshot (edits from older
        // publishers, or a chat-level event). With a snapshot the thread is
        // already current; a background reconcile is enough.
        if (!isMessageRow(frame.message)) {
          void queryClient.invalidateQueries({ queryKey: ["messages", frame.chatId] });
          // Edits, deletes and pins inside a thread arrive as a chat-level frame with
          // no row, and a mounted panel must not keep showing the old text: prefix
          // invalidation touches the threads of this chat that are actually open.
          void queryClient.invalidateQueries({
            queryKey: ["thread", frame.chatId],
            refetchType: "active",
          });
        }
      } else {
        // Cross-instance fallback frames have no gameId. Games must reconcile
        // too, otherwise a remote move can remain invisible indefinitely.
        void queryClient.invalidateQueries({ queryKey: ["game"], refetchType: "active" });
        void queryClient.invalidateQueries({ queryKey: ["games"], refetchType: "active" });
        // Fallback tick: we know something changed but not where. Refresh only
        // the threads already in the cache, and only those being observed, so
        // this cannot fan out into a request per chat ever opened.
        void queryClient.invalidateQueries({
          queryKey: ["messages"],
          refetchType: "active",
        });
        void queryClient.invalidateQueries({
          queryKey: ["thread"],
          refetchType: "active",
        });
      }
    });
  }, [queryClient]);
}
