"use client";
import { useSyncExternalStore } from "react";

/**
 * `prefers-reduced-motion`, as a value React can read.
 *
 * The stylesheet already collapses every animation for this preference (one
 * `@media` block at the end of `globals.css`), but CSS can only shorten what it
 * is given: an `<img>` pointing at an animated WebP keeps looping no matter what
 * the duration says. Choosing the still source is a decision about WHICH URL to
 * request, so it has to happen in JavaScript — and `useSyncExternalStore` is the
 * right tool because the media query is exactly that: an external store with a
 * subscribe and a snapshot, no effect, no first-paint flash of the wrong source.
 */
const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(QUERY);
  mq.addEventListener?.("change", onChange);
  return () => mq.removeEventListener?.("change", onChange);
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(QUERY).matches : false),
    () => false
  );
}
