"use client";

/**
 * Haptics — the phone's own voice, used sparingly.
 *
 * ── WHY A TINY MODULE AND NOT CALLS IN PLACE ────────────────────────────────
 * `navigator.vibrate` exists in one place today (holding a message to select),
 * so every other moment that deserves a tap does not get one — and the one that
 * did had its own inline `typeof navigator !== "undefined" && typeof
 * navigator.vibrate === "function"` guard, which is the kind of line that gets
 * copy-pasted wrong. This is that guard, once, plus a named vocabulary so the
 * app can talk about a "tap" and a "success" instead of milliseconds.
 *
 * ── WHY IT IS SILENT BY DEFAULT ON DESKTOP, AND WHY IT CANNOT THROW ─────────
 * Vibration is a phone feature; calling it on a laptop is a no-op at best and a
 * permission prompt in some browsers. And iOS Safari does not implement
 * `navigator.vibrate` at all — it must degrade to silence rather than an error,
 * because a missing vibration is never worth breaking a send.
 *
 * ── WHY THE PATTERNS ARE THIS SHORT ─────────────────────────────────────────
 * Anything over ~30 ms of continuous buzz reads as a notification, not as
 * feedback for a thing you just did. These are deliberately at the "you can
 * barely tell it happened" end: the design rule for this app is that the UI
 * should be calm, and a phone that rattles on every keystroke is not calm.
 */
type Pattern = number | number[];

const TAP: Pattern = 10;
const SUCCESS: Pattern = [12, 40, 12];
const WARN: Pattern = [20, 60, 20];
const ERROR: Pattern = [30, 50, 30];

/** Off unless the person asked for it: `haptics` is a preference, not a default. */
let enabled = true;

/** Called by the prefs provider whenever the preference changes. */
export function setHapticsEnabled(next: boolean): void {
  enabled = next;
}

function vibrate(pattern: Pattern): void {
  if (!enabled) return;
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(pattern);
  } catch {
    /* Vibration is best-effort: a refusal must never surface as an error. */
  }
}

export const haptics = {
  /** A control was pressed. Also the long-press acknowledgement. */
  tap: () => vibrate(TAP),
  /** Something left this device: a message sent, a reaction added. */
  success: () => vibrate(SUCCESS),
  /** A destructive action is one tap from happening. */
  warn: () => vibrate(WARN),
  /** Something failed — a refused send is the main case. */
  error: () => vibrate(ERROR),
} as const;
