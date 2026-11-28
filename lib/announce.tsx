"use client";
/**
 * Screen-reader announcements for changes that happen silently — a delivery
 * mark flipping from pending to sent, an upload finishing in the background.
 * Toasts and form errors already announce (sonner and the form fields carry
 * their own live regions); this is for state that changes in place with no
 * visual event a screen reader would notice.
 *
 * One polite region lives in the app shell (see LiveRegion below); `announce`
 * writes into it from anywhere, including plain callbacks. Polite, never
 * assertive: the user is mid-conversation, and a message settling must not
 * interrupt what is being read.
 */
let region: HTMLElement | null = null;

/** Called once by <LiveRegion /> on mount. */
export function bindLiveRegion(el: HTMLElement | null): void {
  region = el;
}

/** Speak a short status line. Never pass user-authored text. */
export function announce(text: string): void {
  if (!region || !text) return;
  // Clear first so repeating the same message still announces.
  region.textContent = "";
  window.setTimeout(() => {
    if (region) region.textContent = text;
  }, 50);
}

/** The single polite live region, mounted in the app shell. */
export function LiveRegion() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
      ref={bindLiveRegion}
    />
  );
}
