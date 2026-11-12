"use client";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { isRealtimeLive, onRealtimeStatusChange, subscribeRealtime } from "@/lib/realtime-client";
import { TYPING_PING_MS, TYPING_POLL_MS, TYPING_TTL_MS } from "@/lib/constants";
import { useCurrentUserId } from "@/lib/current-user";

/**
 * Activity indicators ("typing…" / "recording…").
 *
 * Nothing here is persisted. Signals arrive on the SSE stream and each one is
 * given an expiry; the indicator disappears on its own if the other side goes
 * quiet, closes the tab, or loses the network. That self-healing property is
 * why there is no "stopped typing" cleanup path to get wrong — the same
 * reasoning as timestamp-derived presence in Phase 0.
 */

export type ChatActivityKind = "typing" | "recording";

export type ActivityPerson = {
  id: string;
  name: string;
  kind: ChatActivityKind;
};

/** Kept for compatibility with existing UI/tests. */
export type TypingPerson = ActivityPerson;

type StoredActivity = ActivityPerson & { expiresAt: number };
type ActivityMap = ReadonlyMap<string, ActivityPerson[]>;

/*
 * ONE store for the tab, not one per hook.
 *
 * The chat list and the open thread both show who is typing, so this used to
 * run twice: two stream subscriptions, two one-second sweeps and — the part
 * that cost money — two copies of the reconcile poll below, each asking
 * GET /api/typing every TYPING_POLL_MS for as long as the tab was visible.
 * That was about a hundred requests a minute from an idle tab with one chat
 * open, and nine in ten of everything the app sent to the server, to refresh
 * a hint that is on screen for a few seconds a day.
 *
 * Two things were wrong, and both are fixed here rather than tuned:
 *
 *   1. The poll ran even while the stream was delivering. The stream already
 *      carries every typing frame — the in-process fan-out AND the durable
 *      cross-instance row — so with a live stream the poll could only ever
 *      repeat what had just arrived. It is the fallback for a stream that is
 *      NOT delivering (a proxy that buffers text/event-stream), so that is
 *      now the only time it runs.
 *   2. Every component that asked had its own copy. The state lives at module
 *      level and components read it through useSyncExternalStore, so there is
 *      one subscription, at most one poll and at most one sweep however many
 *      of them are mounted.
 */
const EMPTY_ACTIVITY: ActivityMap = new Map();

/** chatId → actorId → {name, kind, expiresAt}. */
const entries = new Map<string, Map<string, StoredActivity>>();
/** What components render. Replaced only when the visible set changes. */
let snapshot: ActivityMap = EMPTY_ACTIVITY;
const activityListeners = new Set<() => void>();
let stopActivityStore: (() => void) | null = null;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

function sameActivity(a: ActivityMap, b: ActivityMap): boolean {
  if (a.size !== b.size) return false;
  for (const [chatId, people] of b) {
    const before = a.get(chatId);
    if (!before || before.length !== people.length) return false;
    for (let i = 0; i < people.length; i++) {
      if (people[i].id !== before[i].id || people[i].kind !== before[i].kind) return false;
    }
  }
  return true;
}

/**
 * Drop what has expired, and tell components if the visible set changed.
 *
 * Entries expire on a timer rather than only on the next event, otherwise the
 * last person to type would appear stuck typing forever. The timer only exists
 * while somebody IS typing: an idle tab has nothing to sweep.
 */
function publishActivity() {
  const now = Date.now();
  const next = new Map<string, ActivityPerson[]>();
  for (const [chatId, people] of entries) {
    const live: ActivityPerson[] = [];
    for (const [actorId, person] of people) {
      if (person.expiresAt > now) live.push({ id: person.id, name: person.name, kind: person.kind });
      else people.delete(actorId);
    }
    if (live.length > 0) next.set(chatId, live);
    else entries.delete(chatId);
  }

  if (entries.size === 0) {
    if (sweepTimer !== null) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  } else if (sweepTimer === null) {
    sweepTimer = setInterval(publishActivity, 1_000);
  }

  // Same content — avoid a pointless render on every sweep.
  if (sameActivity(snapshot, next)) return;
  snapshot = next.size === 0 ? EMPTY_ACTIVITY : next;
  for (const listener of activityListeners) listener();
}

function remember(chatId: string, person: ActivityPerson) {
  let people = entries.get(chatId);
  if (!people) {
    people = new Map<string, StoredActivity>();
    entries.set(chatId, people);
  }
  people.set(person.id, { ...person, expiresAt: Date.now() + TYPING_TTL_MS });
}

/**
 * Reconcile against the server's in-process store.
 *
 * The fallback for a stream that is not delivering. It only ADDS/refreshes —
 * removals still come from an explicit stop or the TTL sweep, so a slightly
 * stale answer cannot wipe a signal the stream delivered a moment ago.
 */
function pullActivity() {
  if (typeof fetch !== "function") return;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  void fetch("/api/typing", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((body: { chats?: Record<string, ActivityPerson[]> } | null) => {
      // The last component may have unmounted while this was in flight.
      if (!body?.chats || stopActivityStore === null) return;
      let changed = false;
      for (const [chatId, people] of Object.entries(body.chats)) {
        if (!Array.isArray(people)) continue;
        for (const person of people) {
          if (!person?.id) continue;
          remember(chatId, {
            id: person.id,
            name: person.name || "Someone",
            kind: person.kind === "recording" ? "recording" : "typing",
          });
          changed = true;
        }
      }
      if (changed) publishActivity();
    })
    .catch(() => {});
}

function startActivityStore(): () => void {
  const offFrames = subscribeRealtime((frame) => {
    if (frame.type !== "typing" || !frame.chatId || !frame.actorId) return;
    if (frame.active) {
      remember(frame.chatId, {
        id: frame.actorId,
        name: frame.actorName || "Someone",
        kind: frame.kind ?? "typing",
      });
    } else {
      entries.get(frame.chatId)?.delete(frame.actorId);
    }
    publishActivity();
  });

  // The poll exists exactly while the stream is NOT delivering. Starting it
  // without an immediate request is deliberate: a routine reconnect (the server
  // ends every stream after a few minutes) is live again before the first tick,
  // so it costs nothing.
  let poll: ReturnType<typeof setInterval> | null = null;
  const followStream = () => {
    if (isRealtimeLive()) {
      if (poll !== null) {
        clearInterval(poll);
        poll = null;
      }
    } else if (poll === null) {
      poll = setInterval(pullActivity, TYPING_POLL_MS);
    }
  };
  const offStatus = onRealtimeStatusChange(followStream);
  followStream();
  // One read on the way in, so somebody already mid-sentence shows at once
  // instead of on their next ping.
  pullActivity();

  return () => {
    offFrames();
    offStatus();
    if (poll !== null) clearInterval(poll);
    if (sweepTimer !== null) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    entries.clear();
    snapshot = EMPTY_ACTIVITY;
  };
}

function subscribeActivity(listener: () => void): () => void {
  activityListeners.add(listener);
  if (stopActivityStore === null) stopActivityStore = startActivityStore();
  return () => {
    activityListeners.delete(listener);
    if (activityListeners.size === 0 && stopActivityStore !== null) {
      const stop = stopActivityStore;
      stopActivityStore = null;
      stop();
    }
  };
}

const readActivity = () => snapshot;
const readServerActivity = () => EMPTY_ACTIVITY;

/** The map with one person removed from every chat; the same map if they are in none. */
function withoutPerson(all: ActivityMap, personId: string | null): ActivityMap {
  if (!personId) return all;
  let filtered: Map<string, ActivityPerson[]> | null = null;
  for (const [chatId, people] of all) {
    if (!people.some((p) => p.id === personId)) continue;
    filtered ??= new Map(all);
    const others = people.filter((p) => p.id !== personId);
    if (others.length > 0) filtered.set(chatId, others);
    else filtered.delete(chatId);
  }
  return filtered ?? all;
}

/**
 * A tab-wide map of every chat's current activity, so the chat list can show
 * "typing…"/"recording…" while the thread itself is closed. Any number of
 * components may call this; they all read the one store above.
 */
export function useChatActivityMap(): ReadonlyMap<string, ActivityPerson[]> {
  const all = useSyncExternalStore(subscribeActivity, readActivity, readServerActivity);

  /**
   * Our own id, so our own signal can be dropped on the way out.
   *
   * Typing reaches the browser by two routes, and only one of them used to
   * exclude the sender. The live fan-out builds an `audience` that leaves the
   * typist out (lib/realtime.ts), but the durable cross-instance row is
   * delivered through /api/events to every participant of the chat — including
   * the person who wrote it. Nothing on the way in checked, so your own
   * keystrokes came straight back at you, and in a direct chat
   * `activityLabel` renders that as a bare "is typing…" with no name: you
   * appeared to be watching somebody type while they were offline and had not
   * opened the app at all. In a group it showed your own name typing.
   *
   * Filtering here — the one place every route converges, the stream and the
   * poll alike — makes the indicator correct regardless of what any server
   * path does.
   */
  const myId = useCurrentUserId();
  return useMemo(() => withoutPerson(all, myId), [all, myId]);
}

/** Who is currently typing/recording in this chat. */
export function useTypingIndicator(chatId: string | null): ActivityPerson[] {
  const activities = useChatActivityMap();
  return chatId ? (activities.get(chatId) ?? []) : [];
}

/**
 * A short label for the header / chat-list subtitle, e.g. "is typing…",
 * "Ana is typing…", "is recording…" or "Ana is recording…".
 */
export function activityLabel(people: ActivityPerson[], chatType: string): string | null {
  if (!people.length) return null;

  const recording = people.filter((p) => p.kind === "recording");
  if (recording.length > 0) {
    if (chatType === "direct") return "is recording…";
    if (recording.length === 1) return `${recording[0].name} is recording…`;
    if (recording.length === 2) return `${recording[0].name} and ${recording[1].name} are recording…`;
    return `${recording[0].name} and ${recording.length - 1} others are recording…`;
  }

  const typing = people.filter((p) => p.kind === "typing");
  if (typing.length === 0) return null;
  if (chatType === "direct") return "is typing…";
  if (typing.length === 1) return `${typing[0].name} is typing…`;
  if (typing.length === 2) return `${typing[0].name} and ${typing[1].name} are typing…`;
  return `${typing[0].name} and ${typing.length - 1} others are typing…`;
}

/**
 * Announce that the local user is doing something in a chat.
 *
 * Returns a function to call when the activity starts and a false/stop variant.
 * It throttles to one request per TYPING_PING_MS — a POST per character would
 * be absurd — and sends a single "stopped" when the user goes quiet, sends, or
 * cancels a recording.
 */
export function useActivitySignal(chatId: string | null) {
  const active = useRef<Record<ChatActivityKind, boolean>>({ typing: false, recording: false });
  const lastPing = useRef<Record<ChatActivityKind, number>>({ typing: 0, recording: 0 });
  const pings = useRef<Record<ChatActivityKind, ReturnType<typeof setInterval> | null>>({
    typing: null,
    recording: null,
  });
  const stopTimers = useRef<Record<ChatActivityKind, ReturnType<typeof setTimeout> | null>>({
    typing: null,
    recording: null,
  });

  const post = useCallback((id: string, kind: ChatActivityKind, isActive: boolean) => {
    void fetch(`/api/chats/${encodeURIComponent(id)}/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: isActive, kind }),
      // A typing/recording hint must never delay or fail anything the user
      // cares about.
      keepalive: true,
    }).catch(() => {});
  }, []);

  const stopKind = useCallback(
    (kind: ChatActivityKind) => {
      if (pings.current[kind]) {
        clearInterval(pings.current[kind]);
        pings.current[kind] = null;
      }
      if (stopTimers.current[kind]) {
        clearTimeout(stopTimers.current[kind]);
        stopTimers.current[kind] = null;
      }
      if (active.current[kind] && chatId) {
        active.current[kind] = false;
        lastPing.current[kind] = 0;
        post(chatId, kind, false);
      }
    },
    [chatId, post]
  );

  const sendPing = useCallback(
    (kind: ChatActivityKind) => {
      if (!chatId || !active.current[kind]) return;
      const now = Date.now();
      if (lastPing.current[kind] === 0 || now - lastPing.current[kind] >= TYPING_PING_MS) {
        lastPing.current[kind] = now;
        post(chatId, kind, true);
      }
    },
    [chatId, post]
  );

  const onActivity = useCallback(
    (kind: ChatActivityKind, isActive: boolean) => {
      if (!chatId) return;
      if (!isActive) {
        stopKind(kind);
        return;
      }

      active.current[kind] = true;
      sendPing(kind);
      if (!pings.current[kind]) {
        // Keep a long recording alive. A live indicator must refresh every few
        // seconds or its TTL would clear it while the mic is still open.
        pings.current[kind] = setInterval(() => sendPing(kind), TYPING_PING_MS);
      }

      // Typing should also clear on its own if the user types once and leaves:
      // the periodic refresh only stops when we decide to stop.
      if (kind === "typing") {
        if (stopTimers.current[kind]) clearTimeout(stopTimers.current[kind]);
        stopTimers.current[kind] = setTimeout(() => stopKind(kind), TYPING_PING_MS + 500);
      }
    },
    [chatId, sendPing, stopKind]
  );

  // Switching chats or unmounting must not leave a stale indicator behind.
  useEffect(() => {
    return () => {
      for (const kind of ["typing", "recording"] as const) {
        stopKind(kind);
      }
    };
  }, [chatId, stopKind]);

  const stopActivity = useCallback((kind: ChatActivityKind) => onActivity(kind, false), [onActivity]);
  const onKeystroke = useCallback(() => onActivity("typing", true), [onActivity]);
  const stopTyping = useCallback(() => stopActivity("typing"), [stopActivity]);

  return { onKeystroke, stopTyping, onActivity, stopActivity };
}

/**
 * Backwards-compatible wrapper around useActivitySignal for typing only.
 */
export function useTypingSignal(chatId: string | null) {
  const signal = useActivitySignal(chatId);
  return { onKeystroke: signal.onKeystroke, stopTyping: signal.stopTyping };
}
