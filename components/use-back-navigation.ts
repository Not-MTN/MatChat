"use client";
import { useEffect, useId, useRef } from "react";

/**
 * Phone back-button support for the app's main pane.
 *
 * Opening a chat — or Music — replaces the chat list on a phone, but that was
 * React state and nothing else. The browser's history never grew an entry, so
 * Android's back button (hardware key or gesture) had nothing to pop and left
 * the app entirely. From the user's chair that is not "back didn't work", it is
 * "the app closed on me", and getting back in means relaunching and waiting for
 * the chat list again.
 *
 * ── At every width, not only where the pane covers the list ─────────────────
 * This used to claim an entry only below `md`: the reasoning was that on a wide
 * screen the list and the thread are side by side, nothing is covered, and back
 * should therefore leave the site. In practice that made the browser's back
 * button mean two different things depending on window width, and on a desktop
 * the one thing a person wanted from it — come back out of this conversation —
 * was the one thing it did not do. The report was blunt: "when you back it still
 * quits the whole site instead of just leaving the chat".
 *
 * So the rule is now the same everywhere, and it is the rule the native apps use:
 * an open conversation is a step, and back takes that step. Whatever the viewport
 * is doing is the layout's business, not the history's. Leaving the site is still
 * one more press — from the list, which is where back has always left from.
 *
 * ── How the entry is managed ────────────────────────────────────────────────
 * Exactly ONE entry, meaning "the chat list is covered by a pane":
 *
 *   • opening a thread (or Music) pushes it
 *   • the system back button pops it, and we close the pane
 *   • the on-screen back arrow pops the same entry, so history stays in step
 *     with what is on screen instead of drifting a press behind it
 *
 * One entry rather than one per chat is deliberate: opening chat → chat → chat
 * and pressing back should return to the list, not replay every conversation
 * opened since launch.
 *
 * The URL is never touched — only the history state object — so this cannot
 * desync Next's router, and whatever state Next itself put there is preserved
 * by spreading it rather than replacing it. It is also what makes iOS's
 * swipe-from-left-edge work: that gesture is a history back, so it fires
 * `popstate` and lands in the same handler as Android's button.
 */
const FLAG = "matchatMainPaneOpen";

/** Whether the current history entry is one this hook owns. */
function ownsCurrentEntry(): boolean {
  if (typeof window === "undefined") return false;
  const state = window.history.state as Record<string, unknown> | null;
  return state?.[FLAG] === true;
}

/**
 * Keep one history entry alive for as long as `open` is true and the pane is
 * covering the list.
 *
 * `onClose` is called when the system back button pops that entry. It is read
 * through a ref so the listener can be registered once: re-subscribing on every
 * render would be harmless but noisy, and a stale-closure bug here is exactly
 * the kind that only shows up on a phone.
 */
export function useMainPaneBack(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  const claimRef = useRef(false);

  /**
   * Set while WE pop the entry, so the `popstate` it triggers is not mistaken
   * for the user pressing back — without this, tapping the on-screen back arrow
   * would close the pane and then have the pop handler close it a second time
   * (a no-op today, but a landmine the moment onClose does more than clear
   * state).
   */
  const selfPop = useRef(false);

  // Mirrored into refs in effects, never during render: the popstate listener
  // is registered once and must still see the current handler without being
  // re-subscribed on every render.
  const claim = open;
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    claimRef.current = claim;
  }, [claim]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (claim && !ownsCurrentEntry()) {
      window.history.pushState({ ...window.history.state, [FLAG]: true }, "");
    } else if (!claim && ownsCurrentEntry()) {
      // Closed from inside the app (the header arrow, "back to chats"): retire
      // the entry we pushed, so the next system back does not land on a phantom
      // and eat a press the user meant for something else.
      selfPop.current = true;
      window.history.back();
    }
  }, [claim]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      if (selfPop.current) {
        selfPop.current = false;
        return;
      }
      /*
       * Answer only when we are actually holding the pane open AND the entry we
       * hold is no longer the current one. The second half is what makes this
       * idempotent: a stray `popstate` (a router navigation, a second event from
       * a gesture that already closed the pane) arrives with the pane still
       * claimed for one render, and closing on it would fire the handler twice
       * for one press.
       */
      if (claimRef.current && !ownsCurrentEntry()) closeRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
}

/* ── Sheets, modals and full-screen overlays ───────────────────────────────
 *
 * The same class of bug as the main pane, one level down. Opening the full
 * player, the queue, a playlist or the admin sheet was React state and nothing
 * else, so on a phone the back button had nothing to pop and left the app —
 * from inside a full-screen player, which is exactly where you reach for it.
 *
 * Unlike the pane this is NOT gated on the viewport. A sheet covers the screen
 * at every width, so "back closes it" is right on a desktop browser too.
 */

const OVERLAY_FLAG = "matchatOverlay";

/**
 * Open overlays, innermost last.
 *
 * Module-level, not per-hook: "which overlay does this back press belong to?"
 * is a question about all of them at once. The full player and the queue sheet
 * can be open together, and back must close the queue first, then the player.
 * A stack in one place is the only way several independent hooks can agree on
 * the order they were opened in.
 */
const overlayStack: string[] = [];

function topOverlayIs(id: string): boolean {
  return overlayStack[overlayStack.length - 1] === id;
}

function currentEntryIs(id: string): boolean {
  if (typeof window === "undefined") return false;
  const state = window.history.state as Record<string, unknown> | null;
  return state?.[OVERLAY_FLAG] === id;
}

/**
 * Keep one history entry alive per open overlay, so the system back button
 * closes the innermost one and the next press reaches the one beneath.
 *
 * Closing from inside the app (a close button, a backdrop tap) retires the same
 * entry, so history never drifts a press behind what is on screen.
 */
export function useOverlayBack(open: boolean, onClose: () => void): void {
  /*
   * useId rather than a counter stashed in a ref: stable per instance, and
   * writing to a ref during render is something this repo's react-hooks rules
   * rightly reject.
   */
  const id = useId();
  const closeRef = useRef(onClose);
  const claimed = useRef(false);
  const selfPop = useRef(false);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (open && !claimed.current) {
      claimed.current = true;
      overlayStack.push(id);
      window.history.pushState({ ...window.history.state, [OVERLAY_FLAG]: id }, "");
      return;
    }

    if (!open && claimed.current) {
      claimed.current = false;
      const wasTop = topOverlayIs(id);
      const at = overlayStack.lastIndexOf(id);
      if (at !== -1) overlayStack.splice(at, 1);
      /*
       * Retire our entry only when nothing is stacked above it. history.back()
       * pops whatever is on top, so calling it from underneath another overlay
       * would close that one instead — strictly worse than leaving a stranded
       * entry, which costs one dead press and needs a lower sheet closed while
       * an upper one is still open.
       */
      if (wasTop && currentEntryIs(id)) {
        selfPop.current = true;
        window.history.back();
      }
    }
  }, [open, id]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      if (selfPop.current) {
        selfPop.current = false;
        return;
      }
      // Every open overlay hears the same popstate. Only the innermost one owns
      // the entry the browser just popped; the rest must stay exactly as they
      // are, or one back press would tear the whole stack down.
      if (!topOverlayIs(id)) return;
      claimed.current = false;
      overlayStack.pop();
      closeRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [id]);
}
