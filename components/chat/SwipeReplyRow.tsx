"use client";
import React, { useEffect, useRef } from "react";
import { ReplyIcon } from "./icons";

/**
 * Swipe a message to the left and it becomes the reply target — instantly, the
 * moment the drag passes its threshold, with no button to hit on the way.
 *
 * ── Why the numbers are what they are ───────────────────────────────────────
 * A chat thread is a vertical scroller, so the first job of a horizontal
 * gesture here is to *prove* it is horizontal before it claims anything. Until
 * the finger has moved START_X pixels sideways the gesture is unclaimed; the
 * moment vertical travel wins by RATIO the drag is abandoned and normal
 * scrolling continues untouched. `touch-action: pan-y` says the same thing to
 * the browser, so it never has to guess and never swallows the scroll.
 *
 * THRESHOLD is how far the drag has to go to commit. Small enough that a
 * deliberate flick feels instant, large enough that the abandonment test above
 * has already happened — a swipe that reaches it is never an accident.
 *
 * ── Why the offset never touches React state ────────────────────────────────
 * touchmove fires far faster than React commits. Driving the slide through
 * state would re-render the row on every frame of the drag and the gesture
 * would visibly stutter on a mid-range phone, which is exactly where this
 * matters. The transform is written straight to the element instead; the
 * transition is switched off while the finger is down and back on for the
 * snap-back, so the drag tracks the finger exactly and the release animates.
 */

/** Leftward travel that commits the reply. */
const THRESHOLD = 56;
/** How far the bubble is allowed to slide, so it never leaves the row. */
const MAX_TRAVEL = 96;
/** Sideways travel before the gesture is claimed at all. */
const START_X = 10;
/** Horizontal must beat vertical by this much, or the scroll keeps the gesture. */
const RATIO = 1.6;
/** Snap-back duration on release. */
const SNAP_MS = 160;
/** How long the finger must stay down and still to count as a hold. */
const LONG_PRESS_MS = 450;
/** Drifting further than this cancels a hold — it has become a drag or a scroll. */
const LONG_PRESS_SLOP = 10;

export function SwipeReplyRow({
  enabled,
  onReply,
  onLongPress,
  children,
}: {
  /**
   * False while multi-select is open: a drag there means "drag to select",
   * and answering it with a reply would steal the gesture the user is making.
   */
  enabled: boolean;
  onReply: () => void;
  /**
   * Hold the row still for LONG_PRESS_MS: open message actions, or add to an existing selection.
   * Absent when the caller has no selection to enter.
   */
  onLongPress?: () => void;
  children: React.ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const startX = useRef(0);
  const startY = useRef(0);
  /** Whether this touch is still a candidate for becoming a swipe. */
  const tracking = useRef(false);
  /** One reply per gesture, however far the finger keeps going. */
  const fired = useRef(false);
  /** Set when a gesture committed, to swallow the click the browser still emits. */
  const suppressClick = useRef(false);
  /** Pending hold. Cleared the moment the gesture turns into anything else. */
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);

  const onReplyRef = useRef(onReply);
  useEffect(() => {
    onReplyRef.current = onReply;
  }, [onReply]);
  const onLongPressRef = useRef(onLongPress);
  useEffect(() => {
    onLongPressRef.current = onLongPress;
  }, [onLongPress]);

  const clearPress = () => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  // Never leave a timer running past unmount.
  useEffect(() => clearPress, []);

  const hintRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  /*
   * Double-click → reply (7.13, the pointer half). A swipe is the phone's way
   * to answer without opening a menu; a double-click is the mouse's, and it is
   * the gesture people already make on a message they want to answer.
   *
   * Two things it must not steal. A double-click on a CONTROL inside the bubble
   * — a reaction pill, a link, the ⋯ trigger — belongs to that control, so the
   * gesture is claimed only on the message itself. And a double-click selects a
   * word on the way in, which would leave a highlighted word sitting behind a
   * freshly opened reply bar; that selection is dropped once the reply is open.
   *
   * Bound imperatively rather than as a JSX prop: the row is a scrollable
   * surface, not a button, and a `onDoubleClick` prop here reads to the a11y
   * linter as a control that takes no keyboard focus — which is exactly what
   * this is not.
   */
  const enabledRef = useRef(enabled);
  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onDoubleClick = (e: MouseEvent) => {
      if (!enabledRef.current) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "button, a, input, textarea, select, label, [role='button'], [role='link'], [contenteditable='true']"
        )
      ) {
        return;
      }
      suppressClick.current = true;
      onReplyRef.current();
      el.ownerDocument.getSelection?.()?.removeAllRanges();
    };
    el.addEventListener("dblclick", onDoubleClick);
    return () => el.removeEventListener("dblclick", onDoubleClick);
  }, []);

  /**
   * Slide the bubble and reveal the reply affordance behind it. Both are
   * written straight to the DOM — see the note on React state above.
   */
  const setOffset = (px: number, animate: boolean) => {
    const el = innerRef.current;
    if (el) {
      el.style.transition = animate ? `transform ${SNAP_MS}ms ease-out` : "none";
      el.style.transform = px ? `translateX(${px}px)` : "";
    }
    const hint = hintRef.current;
    if (hint) hint.style.opacity = px ? "1" : "0";
  };

  const release = () => {
    clearPress();
    if (!tracking.current) return;
    tracking.current = false;
    setOffset(0, true);
  };

  return (
    <div
      ref={rootRef}
      className="relative w-full touch-pan-y"
      role="presentation"
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (!t) return;
        startX.current = t.clientX;
        startY.current = t.clientY;
        fired.current = false;
        held.current = false;
        suppressClick.current = false;
        // Swiping is off while multi-select is open; holding is not — a hold is
        // how you add the NEXT message to a selection that already exists.
        tracking.current = enabled;
        clearPress();
        if (onLongPressRef.current) {
          pressTimer.current = setTimeout(() => {
            pressTimer.current = null;
            // The hold wins the gesture, so it must not also become a swipe.
            tracking.current = false;
            // Wait for release before opening a portal under the finger: an
            // otherwise synthesized click could activate a menu item by accident.
            held.current = true;
            setOffset(0, true);
          }, LONG_PRESS_MS);
        }
      }}
      onTouchMove={(e) => {
        const t = e.touches[0];
        if (!t) return;
        const dx = t.clientX - startX.current;
        const dy = t.clientY - startY.current;

        // A hold turns into a drag or a scroll the moment the finger drifts.
        if (Math.hypot(dx, dy) > LONG_PRESS_SLOP) { clearPress(); held.current = false; }

        if (!enabled || !tracking.current) return;

        // Not enough sideways travel to call it yet — leave the scroll alone.
        if (Math.abs(dx) < START_X) return;

        // The scroll owns this gesture: vertical is winning.
        if (Math.abs(dx) < Math.abs(dy) * RATIO) {
          tracking.current = false;
          setOffset(0, false);
          return;
        }

        // A rightward drag is not ours (and is the browser's own back gesture on
        // iOS) — keep the row still rather than fighting it.
        if (dx > 0) {
          setOffset(0, false);
          return;
        }

        const travel = Math.max(-MAX_TRAVEL, dx);
        setOffset(travel, false);

        if (!fired.current && -travel >= THRESHOLD) {
          fired.current = true;
          suppressClick.current = true;
          tracking.current = false;
          // A committed swipe is not also a hold.
          clearPress();
          setOffset(0, true);
          onReplyRef.current();
        }
      }}
      onTouchEnd={(e) => {
        const committed = held.current;
        held.current = false;
        release();
        if (committed) {
          e.preventDefault();
          suppressClick.current = true;
          onLongPressRef.current?.();
        }
      }}
      onTouchCancel={() => { held.current = false; release(); }}
      onContextMenu={(e) => {
        // A long press on mobile text normally raises the browser's own callout
        // ("Copy / Look Up / Share"). That menu and this app's hold gesture are
        // competing for the same finger, and showing both is worse than either:
        // the user asks to select and gets a system sheet on top of it. The
        // callout is suppressed on the row; text selection itself is untouched,
        // so drag-to-select and double-tap still work wherever the browser
        // allows them.
        if (onLongPressRef.current) e.preventDefault();
      }}
      onClickCapture={(e) => {
        // A committed swipe still produces a click on the way out. Left
        // alone it would land on the bubble and open the menu or toggle a
        // selection — the reply the user just asked for, plus something they
        // did not.
        if (suppressClick.current) {
          suppressClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {/* The reply affordance sits behind the bubble and is revealed by the slide. */}
      <div
        ref={hintRef}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 end-0 flex items-center pe-3 text-muted opacity-0"
        data-swipe-reply-hint
      >
        <ReplyIcon />
      </div>
      <div ref={innerRef} className="flex w-full will-change-transform">
        {children}
      </div>
    </div>
  );
}
