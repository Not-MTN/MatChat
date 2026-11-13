"use client";
import { useEffect, useRef, useState } from "react";
import { isTempId } from "@/lib/chat-format";
import { MAX_MESSAGES_PER_PAGE } from "@/lib/constants";
import { useRecordViews } from "@/lib/chat-queries";
import type { MessageRow } from "@/lib/chat-format";

/**
 * "Seen" bookkeeping for an open thread: the read marker and channel views.
 *
 * ── READ ≠ OPEN ─────────────────────────────────────────────────────────────
 * A chat left open in a background tab, or scrolled up in history while new
 * messages land below, has not been read. So the marker requires the tab to be
 * VISIBLE and the view to be at the bottom, and it marks up to the newest
 * message actually *rendered* rather than to wall-clock now — which would
 * silently swallow anything that arrived between the last render and the
 * request. `markedUpTo` stops a re-mark on every poll: only a genuinely newer
 * message triggers one.
 *
 * ── VIEWS ARE A CHANNEL CONCEPT ─────────────────────────────────────────────
 * Channel posts additionally report a view, which is what lets an author see
 * how many people read a broadcast. Same visibility rule, and `viewedIds` stops
 * the same post being re-reported on every poll. Failures are ignored by the
 * hook: a missed view is not worth interrupting a reader for.
 *
 * Both live here rather than in `ChatWindow` because they are pure bookkeeping
 * over props the window already has, and that file has a hard line budget in
 * the gate.
 */
export function useThreadMarks({
  chatId,
  chatType,
  messages,
  atBottom,
  markRead,
}: {
  chatId: string;
  chatType: string | undefined;
  messages: MessageRow[];
  atBottom: boolean;
  markRead: (input: { chatId: string; readAt: string }) => void;
}) {
  const markedUpTo = useRef<string | null>(null);

  useEffect(() => {
    markedUpTo.current = null;
  }, [chatId]);

  useEffect(() => {
    if (!chatId || !atBottom) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    // Newest non-optimistic message: a temp row has no server timestamp to
    // anchor the marker to.
    let newest: MessageRow | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (!isTempId(messages[i].id)) {
        newest = messages[i];
        break;
      }
    }
    if (!newest) return;
    if (markedUpTo.current && markedUpTo.current >= newest.createdAt) return;

    markedUpTo.current = newest.createdAt;
    markRead({ chatId, readAt: newest.createdAt });
  }, [chatId, atBottom, messages, markRead]);

  const viewedIds = useRef<Set<string>>(new Set());
  const recordViews = useRecordViews(chatId);
  const recordViewsMutate = recordViews.mutate;

  useEffect(() => {
    // A new thread starts with nothing recorded — and this has to run before the
    // reporting effect below for the first render of that thread.
    viewedIds.current = new Set();
    if (!chatId || chatType !== "channel") return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    const seen = viewedIds.current;
    const fresh = messages
      .filter((m) => !isTempId(m.id) && !m.deletedAt && !seen.has(m.id))
      .map((m) => m.id);
    if (fresh.length === 0) return;

    for (const id of fresh) seen.add(id);
    recordViewsMutate(fresh.slice(0, MAX_MESSAGES_PER_PAGE));
  }, [chatId, chatType, messages, recordViewsMutate]);

  // Returning to the tab with the thread already at the bottom counts as
  // reading it, so re-run the check when visibility changes.
  const [, forceVisibilityCheck] = useState(0);
  useEffect(() => {
    const onVisible = () => forceVisibilityCheck((n) => n + 1);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);
}
