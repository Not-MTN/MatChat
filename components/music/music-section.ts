"use client";
import { useLayoutEffect, useSyncExternalStore } from "react";

/**
 * "Is the Music section on screen?" — a ref-counted document signal.
 *
 * The mini player is global chrome (see MusicPlayerBridge): it shows in the
 * Music section, in chat, and in games. The Music section wears its own
 * always-dark skin; everywhere else the bar should follow the app's theme.
 * The bar cannot know which surface is under it, so the surface tells the
 * document while it is mounted:
 *
 *   • every music-section surface (MusicSurface, which also covers the
 *     playlist/album sheets it swaps in for itself) claims the signal;
 *   • the claim is ref-counted, so the in-place surface ↔ sheet swap never
 *     flickers the signal off mid-section;
 *   • the chrome subscribes through useSyncExternalStore + MutationObserver —
 *     no polling, no context drilling, and the server snapshot (false) never
 *     disagrees with the first client paint.
 */
const ATTR = "data-music-surface";
let holders = 0;

function subscribe(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
  return () => mo.disconnect();
}

export function useMusicSectionActive(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.getAttribute(ATTR) === "1",
    () => false
  );
}

/** Mount-time claim for a music-section surface. Unclaims on unmount. */
export function useMusicSectionClaim(): void {
  useLayoutEffect(() => {
    const root = document.documentElement;
    holders += 1;
    root.setAttribute(ATTR, "1");
    return () => {
      holders = Math.max(0, holders - 1);
      if (holders === 0) root.removeAttribute(ATTR);
    };
  }, []);
}

/**
 * Bottom padding for every scrolling page in the Music section.
 *
 * In this section the mini player is a bar along the bottom edge
 * (MusicPlayerBridge publishes its height as `--mc-mini-player-b` while it is
 * docked there). The page ends with room for that bar plus a little air, and
 * never with less than the 6rem it had before there was a bar to clear — so
 * the last row of a list can always be scrolled out from under the player.
 */
export const MUSIC_PAGE_PAD_BOTTOM = "max(6rem, calc(var(--mc-mini-player-b, 0px) + 2rem))";
