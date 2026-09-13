"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeRealtime } from "@/lib/realtime-client";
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

/**
 * A tab-wide map of every chat's current activity, so the chat list can show
 * "typing…"/"recording…" while the thread itself is closed. Multiple hooks may
 * read the same map; each uses one SSE subscription.
 */
type StoredActivity = ActivityPerson & { expiresAt: number };

export function useChatActivityMap(): ReadonlyMap<string, ActivityPerson[]> {
  const [activities, setActivities] = useState<ReadonlyMap<string, ActivityPerson[]>>(new Map());
  // chatId → actorId → {name, kind, expiresAt}. A ref so incoming pings don't
  // re-render unless the visible set actually changes.
  const active = useRef(new Map<string, Map<string, StoredActivity>>());

  /**
   * Our own id, so our own signal can be dropped on the way in.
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
   * Filtering here — the one place both routes converge — makes the indicator
   * correct regardless of what any server path does.
   */
  const myId = useCurrentUserId();
  const myIdRef = useRef<string | null>(myId);
  useEffect(() => {
    myIdRef.current = myId;
  }, [myId]);

  useEffect(() => {
    const entries = active.current;
    entries.clear();

    const sync = () => {
      const now = Date.now();
      const next = new Map<string, ActivityPerson[]>();
      for (const [chatId, people] of entries) {
        const live: ActivityPerson[] = [];
        for (const person of people.values()) {
          if (person.expiresAt > now) live.push({ id: person.id, name: person.name, kind: person.kind });
        }
        if (live.length > 0) next.set(chatId, live);
        else entries.delete(chatId);
      }
      setActivities((prev) => {
        // Same content — avoid a pointless render on every 1s heartbeat.
        if (
          prev.size === next.size &&
          [...next.entries()].every(([chatId, people]) => {
            const prevPeople = prev.get(chatId);
            return (
              prevPeople?.length === people.length &&
              people.every((p, i) => p.id === prevPeople[i].id && p.kind === prevPeople[i].kind)
            );
          })
        ) {
          return prev;
        }
        return next;
      });
    };

    const off = subscribeRealtime((frame) => {
      if (frame.type !== "typing" || !frame.chatId || !frame.actorId) return;
      // Our own signal, arriving back through the durable-row path. Dropping it
      // is the whole fix — see myIdRef above.
      if (frame.actorId === myIdRef.current) return;
      let people = entries.get(frame.chatId);
      if (!people) {
        people = new Map<string, StoredActivity>();
        entries.set(frame.chatId, people);
      }
      if (frame.active) {
        people.set(frame.actorId, {
          id: frame.actorId,
          name: frame.actorName || "Someone",
          kind: frame.kind ?? "typing",
          expiresAt: Date.now() + TYPING_TTL_MS,
        });
      } else {
        people.delete(frame.actorId);
      }
      if (people.size === 0) entries.delete(frame.chatId);
      sync();
    });

    // SSE is the instant path. A proxy that buffers text/event-stream would
    // otherwise hide the indicator entirely, so we also reconcile against the
    // in-process store. Poll only ADDS/refreshes — removals still come from an
    // explicit stop or the TTL sweep, so a slightly stale poll cannot wipe a
    // typing signal the stream just delivered.
    const pull = () => {
      if (typeof fetch !== "function") return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void fetch("/api/typing", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { chats?: Record<string, ActivityPerson[]> } | null) => {
          if (!body?.chats) return;
          const now = Date.now();
          let changed = false;
          for (const [chatId, people] of Object.entries(body.chats)) {
            if (!Array.isArray(people) || people.length === 0) continue;
            let map = entries.get(chatId);
            if (!map) {
              map = new Map<string, StoredActivity>();
              entries.set(chatId, map);
            }
            for (const person of people) {
              if (!person?.id) continue;
              // Belt and braces: /api/typing already filters on the stored
              // audience, which excludes the typist — but this is the same
              // guarantee, and it must not depend on remembering that.
              if (person.id === myIdRef.current) continue;
              map.set(person.id, {
                id: person.id,
                name: person.name || "Someone",
                kind: person.kind === "recording" ? "recording" : "typing",
                expiresAt: now + TYPING_TTL_MS,
              });
              changed = true;
            }
          }
          if (changed) sync();
        })
        .catch(() => {});
    };

    pull();
    const poll = setInterval(pull, TYPING_POLL_MS);
    // Sweep expired entries even when no further events arrive.
    const timer = setInterval(sync, 1_000);
    return () => {
      off();
      clearInterval(timer);
      clearInterval(poll);
      entries.clear();
    };
  }, []);

  return activities;
}

/**
 * Who is currently typing/recording in this chat.
 *
 * Entries expire on a timer rather than only on the next event, otherwise the
 * last person to type would appear stuck typing forever.
 */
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
