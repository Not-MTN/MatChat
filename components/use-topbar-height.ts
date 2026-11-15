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
 */
export function useTopbarHeight() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => setEl(node), []);

  useLayoutEffect(() => {
    if (!el) return;
    const root = document.documentElement;

    const publish = () => {
      // The surface can begin below a recovery banner or safe-area inset.
      // Height alone puts the fixed mini player over the tabs in that case.
      root.style.setProperty("--mc-topbar-h", `${Math.max(0, Math.ceil(el.getBoundingClientRect().bottom))}px`);
    };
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
      root.style.removeProperty("--mc-topbar-h");
    };
  }, [el]);

  return ref;
}
