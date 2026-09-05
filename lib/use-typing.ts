"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeRealtime } from "@/lib/realtime-client";
import { TYPING_PING_MS, TYPING_TTL_MS } from "@/lib/constants";

/**
 * Typing indicators.
 *
 * Nothing here is persisted. Signals arrive on the Phase 2 SSE stream and each
 * one is given an expiry; the indicator disappears on its own if the other side
 * goes quiet, closes the tab, or loses the network. That self-healing property
 * is why there is no "stopped typing" cleanup path to get wrong — the same
 * reasoning as timestamp-derived presence in Phase 0.
 */

export type TypingPerson = { id: string; name: string };

/**
 * Who is currently typing in this chat.
 *
 * Entries expire on a timer rather than only on the next event, otherwise the
 * last person to type would appear stuck typing forever.
 */
export function useTypingIndicator(chatId: string | null): TypingPerson[] {
  const [people, setPeople] = useState<TypingPerson[]>([]);
  // id → {name, expiresAt}. A ref so incoming pings don't re-render unless the
  // visible set actually changes.
  const active = useRef(new Map<string, { name: string; expiresAt: number }>());

  useEffect(() => {
    // Copy the ref once: the cleanup below must operate on the same Map this
    // effect populated, even if the ref is repointed by a later render.
    const entries = active.current;
    entries.clear();
    if (!chatId) return;

    const sync = () => {
      const now = Date.now();
      let changed = false;
      for (const [id, entry] of entries) {
        if (entry.expiresAt <= now) {
          entries.delete(id);
          changed = true;
        }
      }
      const next = [...entries.entries()].map(([id, v]) => ({ id, name: v.name }));
      setPeople((prev) => {
        if (
          !changed &&
          prev.length === next.length &&
          prev.every((p, i) => p.id === next[i].id)
        ) {
          return prev; // Same set — avoid a pointless render.
        }
        return next;
      });
    };

    const off = subscribeRealtime((frame) => {
      if (frame.type !== "typing" || frame.chatId !== chatId || !frame.actorId) return;
      if (frame.active) {
        entries.set(frame.actorId, {
          name: frame.actorName || "Someone",
          expiresAt: Date.now() + TYPING_TTL_MS,
        });
      } else {
        entries.delete(frame.actorId);
      }
      sync();
    });

    // Sweep expired entries even when no further events arrive.
    const timer = setInterval(sync, 1_000);
    return () => {
      off();
      clearInterval(timer);
      entries.clear();
    };
  }, [chatId]);

  return people;
}

/**
 * Announce that the local user is typing.
 *
 * Returns a function to call on each keystroke. It throttles to one request per
 * TYPING_PING_MS — a POST per character would be absurd — and sends a single
 * "stopped" when the user goes quiet or the composer is cleared/sent.
 */
export function useTypingSignal(chatId: string | null) {
  const lastPing = useRef(0);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTyping = useRef(false);

  const post = useCallback(
    (id: string, active: boolean) => {
      void fetch(`/api/chats/${encodeURIComponent(id)}/typing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active }),
        // A typing hint must never delay or fail anything the user cares about.
        keepalive: true,
      }).catch(() => {});
    },
    []
  );

  const stop = useCallback(() => {
    if (stopTimer.current) {
      clearTimeout(stopTimer.current);
      stopTimer.current = null;
    }
    if (isTyping.current && chatId) {
      isTyping.current = false;
      lastPing.current = 0;
      post(chatId, false);
    }
  }, [chatId, post]);

  const onKeystroke = useCallback(() => {
    if (!chatId) return;
    const now = Date.now();
    if (now - lastPing.current > TYPING_PING_MS) {
      lastPing.current = now;
      isTyping.current = true;
      post(chatId, true);
    }
    // Auto-stop shortly after the last keystroke, so simply walking away clears
    // the indicator without waiting for the TTL.
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = setTimeout(stop, TYPING_PING_MS + 500);
  }, [chatId, post, stop]);

  // Switching chats or unmounting must not leave a stale indicator behind.
  useEffect(() => stop, [chatId, stop]);

  return { onKeystroke, stopTyping: stop };
}
