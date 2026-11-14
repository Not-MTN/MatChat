"use client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Thread scrolling: sticky-bottom, "am I at the bottom", and per-chat memory.
 *
 * ── THREE BEHAVIOURS, ONE LISTENER ──────────────────────────────────────────
 *  1. **Sticky bottom.** A new message scrolls the reader down — but only if
 *     they are already at the bottom, because yanking text out from under
 *     someone reading history is the rudest thing a chat app does.
 *  2. **`atBottom`** drives the "jump to latest" pill and the read-marking rule.
 *  3. **Position memory.** Leaving a thread and coming back used to always land
 *     at the newest message: right for a chat you read five minutes ago, wrong
 *     for the one you were reading back through. The map lives here, in a ref,
 *     for the lifetime of the component — the shell swaps chats by changing
 *     `chatId`, so the map survives a switch but not a reload. That is
 *     deliberate: "where I was" is device-specific and expires quickly, which
 *     is not something worth syncing or persisting.
 *
 * Only a position that is NOT at the bottom is remembered. At the bottom is the
 * default and needs no entry; remembering it would fight rule 1 on the next
 * message.
 *
 * Extracted from `ChatWindow` rather than living inside it for the same reason
 * everything else there is: that file has a hard line budget in the gate, and
 * the budget exists because it once reached 2,700 lines and stopped being
 * reviewable.
 */
export function useThreadScroll({
  chatId,
  scrollRef,
  nearBottomPx = 60,
  prefetchOlderPx = 240,
}: {
  chatId: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  nearBottomPx?: number;
  prefetchOlderPx?: number;
}) {
  const [atBottom, setAtBottom] = useState(true);
  /**
   * The reader is near the top, so older history is worth fetching.
   *
   * Reported as STATE rather than by calling a fetch function from here: the
   * thread's `fetchOlder` is declared later than this hook (it needs the page
   * cursor), and a hook that took it as an argument would have to be called
   * after it — but the effects that consume `atBottom` run before it. A boolean
   * out of the hook inverts the dependency: the caller owns fetching, this owns
   * geometry.
   */
  const [nearTop, setNearTop] = useState(false);
  const saved = useRef<Map<string, number>>(new Map());

  const stickToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollRef]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < nearBottomPx;
    setAtBottom((prev) => (prev === near ? prev : near));
    if (near) saved.current.delete(chatId);
    else saved.current.set(chatId, el.scrollTop);
    // Start fetching a screen early so history is usually already there.
    const top = el.scrollTop < prefetchOlderPx;
    setNearTop((prev) => (prev === top ? prev : top));
  }, [chatId, scrollRef, nearBottomPx, prefetchOlderPx]);

  // Put the reader back where they were, once, after the thread paints. A frame
  // later because a scrollTop restore into a half-painted list lands wrong.
  // Keyed on the chat only — re-running on every message render would fight the
  // reader's own scrolling.
  useEffect(() => {
    const el = scrollRef.current;
    // Read inside the effect, not during render: the map is a ref, and reading
    // one while rendering is exactly what the rule forbids (and would capture a
    // stale value if the map changed after this render committed).
    const wanted = saved.current.get(chatId);
    if (!el || wanted === undefined) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = wanted;
    });
    return () => cancelAnimationFrame(raf);
  }, [chatId, scrollRef]);

  /** Back to the newest message, and re-arm the sticky behaviour. */
  const jumpToLatest = useCallback(() => {
    stickToBottom();
    setAtBottom(true);
  }, [stickToBottom]);

  return { atBottom, setAtBottom, nearTop, onScroll, stickToBottom, jumpToLatest };
}
