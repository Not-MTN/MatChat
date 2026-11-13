"use client";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/**
 * Row height in pixels for each density, matching ChatRow's own padding/avatar
 * sizing. These are the *rendered* heights, measured from the real component —
 * if the row design changes, these change with it.
 */
export const ROW_HEIGHT_TWO_LINE = 68;
export const ROW_HEIGHT_THREE_LINE = 84;

/**
 * How many rows to render beyond each edge of the viewport.
 *
 * Big enough that a fast flick never exposes blank space before the next
 * render lands, small enough that the DOM stays a few dozen nodes.
 */
const OVERSCAN = 8;

/**
 * The number of rows below which windowing is not worth its own bookkeeping.
 *
 * Short lists render instantly either way, and keeping every row mounted means
 * no spacers, no scroll-offset maths, and no chance of the window interfering
 * with the pull-down archive reveal — which lives at the top of the same
 * scroller and is the feature most likely to be disturbed by it.
 */
export const WINDOW_THRESHOLD = 60;

type Window = { start: number; end: number; padTop: number; padBottom: number };

/**
 * Turn a measured range into the slice actually rendered.
 *
 * Pure and exported so the awkward case can be tested directly: the range is
 * state, so it outlives the count it was measured against. Between a list
 * changing length and the effect re-measuring, this function renders one frame
 * from a stale range — clamping it (start -> count-1) collapses the list to a
 * single row for that frame, which is a visible flash.
 */
export function resolveWindow(
  range: { start: number; end: number },
  count: number,
  rowHeight: number
): Window {
  const usable = range.start < count && range.end <= count;
  const start = usable ? range.start : 0;
  const end = usable ? range.end : Math.min(count, WINDOW_THRESHOLD);
  return {
    start,
    end,
    padTop: start * rowHeight,
    padBottom: Math.max(0, (count - end) * rowHeight),
  };
}

/**
 * Windowed slice of a long chat list.
 *
 * Only the visible rows (plus overscan) are rendered; the rest is replaced by
 * two spacer divs so the scrollbar keeps its full natural length and every
 * scroll position stays exactly where it would be with the whole list mounted.
 *
 * Deliberately not a virtualisation library. The list is a uniform stack of
 * fixed-height rows inside a scroller the sidebar already owns, which is the
 * one case where windowing is a dozen lines of arithmetic — pulling in a
 * dependency would add API surface, its own ResizeObserver, and a second
 * source of truth for scroll position that the archive reveal already reads.
 *
 * @param count  total rows in the list
 * @param rowHeight  fixed height of one row
 * @param getScroller  returns the scrolling ancestor (the sidebar's list div)
 */
export function useListWindow(
  count: number,
  rowHeight: number,
  hostRef: React.RefObject<HTMLDivElement | null>,
  getScroller: () => HTMLElement | null
) {
  const enabled = count > WINDOW_THRESHOLD;

  const [range, setRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(count, WINDOW_THRESHOLD),
  });
  const frame = useRef<number | null>(null);

  const measure = useCallback(() => {
    const scroller = getScroller();
    const host = hostRef.current;
    if (!scroller || !host) return;

    // Where this list starts inside the scroller. The archived row and any
    // section headings sit above it, so the list's own offset is not zero and
    // must be subtracted — otherwise the window drifts by exactly the height
    // of whatever is above it.
    const offset = host.offsetTop - scroller.offsetTop;
    const top = Math.max(0, scroller.scrollTop - offset);
    const visible = scroller.clientHeight || 0;

    const first = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
    const last = Math.min(count, Math.ceil((top + visible) / rowHeight) + OVERSCAN);

    setRange((prev) => (prev.start === first && prev.end === last ? prev : { start: first, end: last }));
  }, [count, rowHeight, getScroller, hostRef]);

  useEffect(() => {
    if (!enabled) return;
    const scroller = getScroller();
    if (!scroller) return;

    // Coalesce to one measurement per frame: scroll fires far faster than the
    // list can usefully re-render, and setState per event would make a flick
    // jankier than not windowing at all.
    const onScroll = () => {
      if (frame.current != null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        measure();
      });
    };

    measure();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => measure()) : null;
    observer?.observe(scroller);

    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      if (frame.current != null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [enabled, measure, getScroller]);

  const window: Window = useMemo(() => {
    if (!enabled) return { start: 0, end: count, padTop: 0, padBottom: 0 };

    return resolveWindow(range, count, rowHeight);
  }, [enabled, range, count, rowHeight]);

  return { enabled, ...window };
}

/**
 * A re-render tick that fires once a minute, for anything that shows a *time*.
 *
 * "Snoozed until 09:00" is quiet until 09:00, at which point it is not — but a
 * chat list that has been open since 08:40 would keep saying so, because nothing
 * in it changed. Rendering `Date.now()` directly is worse than stale: it is an
 * impure call during render, which React is entitled to repeat or skip, so the
 * label and the icon decision could disagree within one commit.
 *
 * The external store is the clock, read through `useSyncExternalStore` so the
 * server renders a stable `false` (the snapshot below is only ever read on the
 * client) and hydration cannot mismatch. One shared one-second-free timer: it
 * fires every minute over the minute boundary, not every second, because a
 * "09:00" label only needs to be right to the minute.
 */
let clockNow = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (!clockTimer) {
    // Re-armed against the wall clock each tick so a throttled background tab
    // does not drift into minute-long gaps between updates.
    clockTimer = setInterval(() => {
      const next = Date.now();
      if (next - clockNow < 1000) return;
      clockNow = next;
      for (const l of clockListeners) l();
    }, 15000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

/**
 * The current time, to roughly the minute, as a value React can see change.
 *
 * Returns 0 on the server and during the hydration render, so no component can
 * render a timestamp before the browser's clock is involved; callers compare
 * against `now || Date.now()` only when a label would otherwise be blank.
 */
export function useNowMinute(): number {
  return useSyncExternalStore(
    subscribeClock,
    () => clockNow,
    () => 0
  );
}
