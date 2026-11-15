"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

/**
 * The width every square tile on a shelf shares — song, playlist, mood and vibe
 * cards alike — and the one larger size. Two numbers for the whole section, so
 * the shelves line up down the page instead of each row picking its own.
 */
export const SHELF_TILE_W = "w-32 sm:w-36 xl:w-40";
export const SHELF_TILE_W_LG = "w-40 sm:w-44 xl:w-48";

/**
 * One horizontal strip for every shelf in the Music section.
 *
 * There were five hand-rolled `flex overflow-x-auto` rows on the home tab and
 * no two behaved alike: some asked for no scrollbar, some showed one, none had
 * a way to move with a mouse that has no horizontal wheel. This is the single
 * row they all use now:
 *
 *   • no scrollbar — the strip is cut off by the edge of the page, which is
 *     already the cue that there is more;
 *   • on a pointer device, an arrow fades in at whichever edge still has cards
 *     beyond it (never at an edge that is already at its end);
 *   • touch scrolling is untouched, and the arrows stay out of the way there.
 *
 * The arrows replace the "see more" chevron each shelf header used to carry,
 * which was always there — including on a row of three cards with nowhere to
 * scroll to.
 */
export function HScroll({
  children,
  className = "",
  label,
  arrows = true,
}: {
  children: React.ReactNode;
  /** Layout of the strip itself: gap and padding. */
  className?: string;
  /** What is being scrolled, for the arrow buttons' accessible names. */
  label?: string;
  /** Pill rows are short and dense; they scroll but do not need arrows. */
  arrows?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  // Re-measure when cards arrive or leave, not on every parent render.
  const count = React.Children.count(children);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // scrollLeft runs negative in RTL; the distance travelled is what matters.
    const travelled = Math.abs(el.scrollLeft);
    const max = el.scrollWidth - el.clientWidth;
    const next = { start: travelled > 4, end: max - travelled > 4 };
    setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
      // Cards arriving (or leaving) change scrollWidth without resizing the strip.
      for (const child of Array.from(el.children)) ro.observe(child);
    }
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, count]);

  const scrollBy = useCallback((pages: number) => {
    const el = ref.current;
    if (!el) return;
    const dir = window.getComputedStyle(el).direction === "rtl" ? -1 : 1;
    try {
      el.scrollBy({ left: dir * pages * el.clientWidth * 0.8, behavior: "smooth" });
    } catch {
      el.scrollLeft += dir * pages * el.clientWidth * 0.8;
    }
  }, []);

  const what = label ? ` ${label}` : "";

  return (
    <div className="group/hscroll relative" data-hscroll="">
      <div
        ref={ref}
        onScroll={measure}
        className={`flex overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
      >
        {children}
      </div>
      {arrows && edges.start ? (
        <ArrowButton side="start" label={`Scroll${what} back`} onClick={() => scrollBy(-1)} />
      ) : null}
      {arrows && edges.end ? (
        <ArrowButton side="end" label={`Scroll${what} forward`} onClick={() => scrollBy(1)} />
      ) : null}
    </div>
  );
}

function ArrowButton({
  side,
  label,
  onClick,
}: {
  side: "start" | "end";
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-hscroll-arrow={side}
      // Hover-capable pointers only: on touch the strip is dragged, and a
      // button over the first card would only be in the way.
      className={`absolute top-1/2 z-[2] hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-line/70 bg-panel text-ink opacity-0 shadow-lg transition-opacity duration-150 hover:bg-panel-2 focus-visible:opacity-100 group-hover/hscroll:opacity-100 [@media(hover:hover)]:flex ${
        side === "start" ? "start-2" : "end-2"
      }`}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="rtl-mirror"
        aria-hidden="true"
      >
        <path d={side === "start" ? "M15 18l-6-6 6-6" : "M9 18l6-6-6-6"} />
      </svg>
    </button>
  );
}
