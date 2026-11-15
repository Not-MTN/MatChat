"use client";
import { useCallback, useLayoutEffect, useState } from "react";

/**
 * Publish the viewport coordinate of a surface's top-bar bottom as
 * `--mc-topbar-h`, and return the ref to
 * put on that bar.
 *
 * Global chrome that docks *under* the top bar — the mini player, chiefly —
 * lives outside every surface, so it cannot know how tall the bar it must
 * clear actually is. Each surface measures its own and writes the number here;
 * the chrome reads it. Same contract as `--mc-mini-player-h`, running the other
 * way.
 *
 * Measured rather than hard-coded because the bars are not the same height:
 * the chat header is a fixed 64px, the Music surface's is taller and grows with
 * its tab row, and both reflow on rotation.
 *
 * A callback ref, not a ref object. MusicSurface swaps itself for PlaylistSheet
 * in place, and a ref object is stable across that swap — so an effect keyed on
 * it would never re-run, and the surface coming back would inherit the other
 * one's height (or none). Keying on the element itself means the measurement
 * re-publishes every time a bar attaches, and clears when it detaches.
 *
 * ── Which edge, and how wide ────────────────────────────────────────────────
 * `edge` says which side of the element is the line the chrome docks against:
 *
 *   • "bottom" (default) — the element IS the top bar; dock under it.
 *   • "top" — the element is the content that follows the bars; dock at its
 *     top. The chat uses this, on the thread scroller: between its header and
 *     the messages a chat can stack a topics row, a pinned strip, a search
 *     panel, an encryption banner… and a line drawn under the header alone put
 *     the player on top of all of them (while the thread, which reserves room
 *     for the player at its own top, kept an empty gap further down).
 *
 * The element's horizontal extent is published too, as `--mc-topbar-x` and
 * `--mc-topbar-w`, so the docked chrome lines up with the pane it belongs to
 * instead of centring on the whole window — on a wide screen the chat pane is
 * neither full-width nor centred once the sidebars are open.
 */
export type TopbarEdge = "bottom" | "top";

/**
 * Every bar currently publishing, newest last. Two can be mounted at once (a
 * game board opened beside a chat); when one leaves, the other re-publishes
 * instead of the chrome dropping to its defaults until the next resize.
 */
const publishers = new Map<HTMLElement, () => void>();

export function useTopbarHeight(edge: TopbarEdge = "bottom") {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => setEl(node), []);

  useLayoutEffect(() => {
    if (!el) return;
    const root = document.documentElement;

    const clear = () => {
      root.style.removeProperty("--mc-topbar-h");
      root.style.removeProperty("--mc-topbar-x");
      root.style.removeProperty("--mc-topbar-w");
    };

    const publish = () => {
      const rect = el.getBoundingClientRect();
      // Not laid out (display:none on this breakpoint): say nothing, so the
      // chrome falls back to its defaults rather than docking at 0,0 × 0.
      if (rect.width <= 0) {
        clear();
        return;
      }
      // The surface can begin below a recovery banner or safe-area inset.
      // Height alone puts the fixed mini player over the tabs in that case.
      const line = edge === "top" ? rect.top : rect.bottom;
      root.style.setProperty("--mc-topbar-h", `${Math.max(0, Math.ceil(line))}px`);
      root.style.setProperty("--mc-topbar-x", `${Math.max(0, Math.round(rect.left))}px`);
      root.style.setProperty("--mc-topbar-w", `${Math.round(rect.width)}px`);
    };
    publishers.set(el, publish);
    publish();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(publish);
      ro.observe(el);
      if (el.parentElement) ro.observe(el.parentElement);
    }
    window.addEventListener("resize", publish);
    window.addEventListener("orientationchange", publish);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", publish);
      window.removeEventListener("orientationchange", publish);
      // Leaving the surface must not strand the next one with a stale offset.
      publishers.delete(el);
      clear();
      Array.from(publishers.values()).pop()?.();
    };
  }, [el, edge]);

  return ref;
}
