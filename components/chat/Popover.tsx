"use client";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A viewport-aware popover (rendered in a portal to <body> so it can never be
 * clipped by an ancestor's overflow, backdrop-filter or transform).
 *
 * This is the piece that fixes the "reaction bar goes outside the box" bug: the
 * box is measured, then placed inside the visible viewport with automatic
 * horizontal clamping and vertical flipping (above the anchor when it fits,
 * otherwise below), on any screen size.
 *
 * Popovers are only ever opened by a user interaction (never server-rendered),
 * so it is safe to render straight into the document body.
 */

export interface RectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const EDGE = 8; // minimum distance kept from the viewport edges

export type XAlign = "start" | "center" | "end";
type YPref = "auto" | "above" | "below";

export function Popover({
  open,
  anchor,
  onClose,
  children,
  alignX = "start",
  preferY = "auto",
  gap = 8,
  width = 360,
  zIndex = 60,
  triggerRef,
  closeOnScrollEls = [],
  className = "",
}: {
  open: boolean;
  anchor: RectLike | null;
  onClose: () => void;
  children: React.ReactNode;
  alignX?: XAlign;
  preferY?: YPref;
  gap?: number;
  width?: number;
  zIndex?: number;
  /** Optional element that toggles the popover; clicks on it are ignored by the
   *  outside-click handler so the toggle can keep working. */
  triggerRef?: React.RefObject<HTMLElement | null>;
  /** Scroll containers that, when scrolled, should dismiss the popover (e.g. the
   *  message thread) so it doesn't drift from its anchor. */
  closeOnScrollEls?: React.RefObject<HTMLElement | null>[];
  className?: string;
}) {
  const [placed, setPlaced] = useState<{ left: number; top: number; visible: boolean }>({
    left: 0,
    top: 0,
    visible: false,
  });
  const [boxWidth, setBoxWidth] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  /** Latest placement callback, so the resize handler can re-run it. */
  const measureRef = useRef<(() => void) | null>(null);

  // Measure and place whenever the popover opens / the anchor moves.
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const box = boxRef.current;
    if (!box) return;

    const measure = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let W = box.offsetWidth;
      const H = box.offsetHeight;

      // Horizontal position + clamp.
      let left: number;
      if (alignX === "end") left = anchor.right - W;
      else if (alignX === "center") left = anchor.left + anchor.width / 2 - W / 2;
      else left = anchor.left;

      if (W > vw - EDGE * 2) {
        W = vw - EDGE * 2;
        left = EDGE;
        setBoxWidth(W);
      }
      left = Math.min(Math.max(left, EDGE), vw - EDGE - W);

      // Vertical position with automatic flip.
      const availAbove = anchor.top - gap - EDGE;
      const availBelow = vh - anchor.bottom - gap - EDGE;
      const wantAbove = preferY === "above" || (preferY === "auto" && availAbove >= availBelow);
      let top: number;
      if (wantAbove && availAbove >= H) {
        top = anchor.top - gap - H;
      } else if (!wantAbove && availBelow >= H) {
        top = anchor.bottom + gap;
      } else if (availAbove >= H) {
        top = anchor.top - gap - H;
      } else if (availBelow >= H) {
        top = anchor.bottom + gap;
      } else {
        // No side fully fits — pin to the larger side and nudge inward.
        top = availAbove >= availBelow ? anchor.top - gap - H : anchor.bottom + gap;
      }
      top = Math.max(EDGE, Math.min(top, vh - EDGE - H));

      setPlaced({ left: Math.max(EDGE, left), top, visible: true });
    };

    measureRef.current = measure;
    measure();
    // Some fonts / emoji can reflow after first paint; re-run once on the next frame.
    const raf = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(raf);
      measureRef.current = null;
    };
  }, [open, anchor, alignX, preferY, gap, width]);

  // Dismiss on outside click or an outside scroll; re-clamp on viewport resize.
  useEffect(() => {
    if (!open || !anchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (boxRef.current && boxRef.current.contains(t)) return;
      if (triggerRef?.current && triggerRef.current.contains(t)) return;
      onClose();
    };
    // Scrolling *inside* the popover (e.g. the emoji grid, its search results)
    // is normal interaction and must not close it — only scrolls that happen
    // elsewhere (the message thread, the page behind) dismiss, because the
    // popover would otherwise drift away from its anchor.
    const onScroll = (e: Event) => {
      if (boxRef.current && e.target instanceof Node && boxRef.current.contains(e.target)) return;
      onClose();
    };
    // A viewport resize (rotate, split view, mobile keyboard) re-places the
    // box rather than cancelling the user's interaction mid-tap.
    const onResize = () => {
      measureRef.current?.();
      if (boxRef.current) {
        // Keep the box inside the viewport even if re-measure shrank it.
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        setPlaced((p) => ({
          ...p,
          left: Math.min(Math.max(p.left, EDGE), Math.max(EDGE, vw - EDGE)),
          top: Math.min(Math.max(p.top, EDGE), Math.max(EDGE, vh - EDGE)),
        }));
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    const scrollEls: HTMLElement[] = [];
    for (const ref of closeOnScrollEls) {
      if (ref && ref.current) scrollEls.push(ref.current);
    }
    scrollEls.forEach((el) => el.addEventListener("scroll", onScroll, true));
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      scrollEls.forEach((el) => el.removeEventListener("scroll", onScroll, true));
    };
  }, [open, anchor, onClose, closeOnScrollEls, triggerRef]);

  if (!open || !anchor) return null;

  const style: React.CSSProperties = {
    position: "fixed",
    left: placed.left,
    top: placed.top,
    zIndex,
    width: boxWidth || width,
    opacity: placed.visible ? 1 : 0,
    pointerEvents: placed.visible ? "auto" : "none",
  };

  return createPortal(
    <div ref={boxRef} style={style} className={`popover-in ${className}`}>
      {children}
    </div>,
    document.body
  );
}
