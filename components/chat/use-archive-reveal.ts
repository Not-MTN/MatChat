"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Telegram-style "pull down to reveal Archived chats".
 *
 * The archived row is not a permanent list item: it lives just above the top of
 * the chat list and is dragged into view by over-scrolling the list upwards.
 * This hook owns only that reveal state — the list itself, its scrolling,
 * ordering, realtime updates and rendering are untouched.
 *
 * How it stays out of the way of other gestures:
 *   • it only listens while the scroller is already at the very top
 *     (scrollTop <= 0), so a normal scroll can never drag the row down;
 *   • it tracks the dominant axis of a touch, so a horizontal swipe on a row
 *     (the configured swipe action) is ignored here;
 *   • it never calls preventDefault on a scroll that the browser should own,
 *     so momentum scrolling keeps its native feel;
 *   • desktop gets the same behaviour through wheel over-scroll, and can also
 *     just click the row once it is pinned.
 *
 * Past `threshold` the row latches open ("pinned") and stays until the user
 * scrolls the list down again — which is what makes it feel like part of the
 * list rather than a separate page.
 */

export const ARCHIVE_ROW_HEIGHT = 56;
const THRESHOLD = 44;
const MAX_PULL = 84;
export const REFRESH_PULL_THRESHOLD = 70;
/** Wheel deltas decay so a single flick does not latch the row open. */
const WHEEL_DECAY_MS = 220;

export interface ArchiveReveal {
  /** Current visible height of the archive row, in px (0 = hidden). */
  height: number;
  /** Whether the row is latched open. */
  pinned: boolean;
  /** True while the finger/wheel is actively dragging it. */
  dragging: boolean;
  /** A longer pull will refresh the list on release. */
  refreshReady: boolean;
  /** Hide the row (e.g. after opening the archive). */
  collapse: () => void;
  /** Show it programmatically (e.g. when leaving the archive view). */
  expand: () => void;
  /** Handlers to spread on the scroll container. */
  handlers: {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
    onTouchEnd: () => void;
    onTouchCancel: () => void;
    onScroll: () => void;
  };
}

/**
 * @param scrollRef the list's scroll container, owned by the caller (so the
 *   hook never has to hand a ref back through its return value).
 */
export function useArchiveReveal(
  enabled: boolean,
  scrollRef: React.RefObject<HTMLDivElement | null>,
  onRefresh?: () => void
): ArchiveReveal {
  const [pull, setPull] = useState(0);
  /** Mirrors `pull` so gesture handlers can read it without stale closures. */
  const pullRef = useRef(0);
  const [pinned, setPinned] = useState(false);
  const [dragging, setDragging] = useState(false);

  const startY = useRef<number | null>(null);
  const startX = useRef<number | null>(null);
  const axis = useRef<"none" | "x" | "y">("none");
  const wheelAcc = useRef(0);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const collapse = useCallback(() => {
    setPinned(false);
    pullRef.current = 0;
    setPull(0);
    wheelAcc.current = 0;
  }, []);

  const expand = useCallback(() => {
    setPinned(true);
    pullRef.current = 0;
    setPull(0);
  }, []);



  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return;
      const t = e.touches[0];
      startY.current = t.clientY;
      startX.current = t.clientX;
      axis.current = "none";
    },
    [enabled]
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled || startY.current == null || startX.current == null) return;
      const t = e.touches[0];
      const dy = t.clientY - startY.current;
      const dx = t.clientX - startX.current;

      if (axis.current === "none") {
        if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
        // A sideways intent belongs to the row's swipe action, not to us.
        axis.current = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (axis.current !== "y") return;
      if (dy <= 0 || (scrollRef.current?.scrollTop ?? 0) > 0) {
        if (dragging) setDragging(false);
        if (pullRef.current !== 0) {
          pullRef.current = 0;
          setPull(0);
        }
        return;
      }
      setDragging(true);
      // Rubber-band: the row resists as it approaches its full height.
      const next = Math.min(MAX_PULL, dy * 0.55);
      pullRef.current = next;
      setPull(next);
    },
    [enabled, dragging, scrollRef]
  );

  const finishTouch = useCallback((cancelled = false) => {
    startY.current = null;
    startX.current = null;
    axis.current = "none";
    setDragging(false);
    // The latch decision reads `pullRef`, not the `setPull` updater argument:
    // a state updater must be pure, and React may invoke it twice (StrictMode),
    // which would fire this side effect twice.
    if (!cancelled && pullRef.current >= REFRESH_PULL_THRESHOLD && onRefresh) onRefresh();
    else if (!cancelled && pullRef.current >= THRESHOLD) setPinned(true);
    pullRef.current = 0;
    setPull(0);
  }, [onRefresh]);

  const onScroll = useCallback(() => {
    // Scrolling the list back down puts the row away again, exactly like
    // scrolling past it would.
    if (!pinned) return;
    if ((scrollRef.current?.scrollTop ?? 0) > ARCHIVE_ROW_HEIGHT / 2) collapse();
  }, [pinned, collapse, scrollRef]);

  // Desktop: over-scrolling upwards with a wheel/trackpad reveals the row too,
  // so the feature is not touch-only. Bound to the element (passive listener)
  // rather than React's synthetic onWheel so it can be removed cleanly.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !enabled) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY >= 0) {
        wheelAcc.current = 0;
        return;
      }
      if (el.scrollTop > 0) return;
      wheelAcc.current += -e.deltaY;
      if (wheelTimer.current) clearTimeout(wheelTimer.current);
      wheelTimer.current = setTimeout(() => {
        wheelAcc.current = 0;
      }, WHEEL_DECAY_MS);
      if (wheelAcc.current >= THRESHOLD) {
        wheelAcc.current = 0;
        setPinned(true);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheelTimer.current) clearTimeout(wheelTimer.current);
    };
  }, [enabled, scrollRef]);

  // Derived rather than reset in an effect: while the reveal is disabled (the
  // contacts tab, or the archive view itself) the row simply reports itself
  // closed, and the previous state is still there when it comes back.
  const height = !enabled
    ? 0
    : pinned
      ? ARCHIVE_ROW_HEIGHT
      : Math.min(pull, ARCHIVE_ROW_HEIGHT);

  return {
    height,
    pinned: enabled && pinned,
    dragging,
    refreshReady: enabled && pull >= REFRESH_PULL_THRESHOLD,
    collapse,
    expand,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd: () => finishTouch(),
      onTouchCancel: () => finishTouch(true),
      onScroll,
    },
  };
}
