"use client";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeAnchored, type Placement, type PlacementResult } from "@/lib/popover";

export interface PopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  children: React.ReactNode;
  prefer?: Placement;
  align?: "center" | "start" | "end";
  gap?: number;
  margin?: number;
  className?: string;
  arrow?: boolean;
  /** Stretch the panel to at least the anchor's width. */
  matchAnchorWidth?: boolean;
  label?: string;
}

/**
 * A floating panel anchored to an element, rendered in a portal on `document.body`.
 *
 * Rendering through a portal is the fix for "the bar goes outside of the box":
 * inside the message list the panel was clipped by `overflow-y-auto` and by the
 * bubble's own bounds, so anything wider than the bubble or above the first
 * message was cut off. On `body` it is clipped by nothing, and
 * lib/popover.placeAnchored keeps it inside the viewport at every screen size —
 * flipping above/below the anchor and sliding sideways as needed.
 *
 * The panel body is a separate component that only exists while `open`, so its
 * measured position resets naturally on each open instead of being cleared by
 * an effect (which would cost an extra render and briefly show the panel at its
 * previous position).
 */
export function Popover(props: PopoverProps) {
  // `document` is absent during SSR; the panel is only ever opened by an
  // interaction, so skipping the server render costs nothing.
  if (!props.open || typeof document === "undefined") return null;
  return <PopoverPanel {...props} />;
}

function PopoverPanel({
  anchorRef,
  onClose,
  children,
  prefer = "top",
  align = "center",
  gap = 10,
  margin = 10,
  className = "",
  arrow = false,
  matchAnchorWidth = false,
  label,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<PlacementResult | null>(null);
  const [anchorWidth, setAnchorWidth] = useState(0);

  // Measure + place. useLayoutEffect so the panel is never painted at 0,0 first.
  useLayoutEffect(() => {
    const reposition = () => {
      const anchorEl = anchorRef.current;
      const panelEl = panelRef.current;
      if (!anchorEl || !panelEl) return;

      const a = anchorEl.getBoundingClientRect();
      setAnchorWidth(a.width);
      setPos(
        placeAnchored({
          anchor: { top: a.top, left: a.left, width: a.width, height: a.height },
          content: { width: panelEl.offsetWidth, height: panelEl.offsetHeight },
          viewport: { width: window.innerWidth, height: window.innerHeight },
          gap,
          margin,
          prefer,
          align,
        })
      );
    };

    reposition();
    // A second pass next frame catches fonts/emoji finishing layout.
    const raf = requestAnimationFrame(reposition);

    window.addEventListener("resize", reposition);
    // Capture phase: catches the message list scrolling, not just the window.
    window.addEventListener("scroll", reposition, true);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(reposition) : null;
    if (ro && panelRef.current) ro.observe(panelRef.current);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      ro?.disconnect();
    };
  }, [anchorRef, gap, margin, prefer, align]);

  // Escape + outside press.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };

    window.addEventListener("keydown", onKey);
    // Deferred so the click that opened the popover doesn't immediately close it.
    const timer = window.setTimeout(() => window.addEventListener("pointerdown", onDown), 0);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [onClose, anchorRef]);

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      className={`popover-panel fixed z-[70] ${className}`}
      style={{
        top: pos?.top ?? -9999,
        left: pos?.left ?? -9999,
        // Hidden until measured, so it never flashes in the wrong place.
        visibility: pos ? "visible" : "hidden",
        transformOrigin: pos?.placement === "bottom" ? "top center" : "bottom center",
        ...(matchAnchorWidth && anchorWidth ? { minWidth: anchorWidth } : null),
      }}
    >
      {children}
      {arrow && pos && (
        <span
          aria-hidden
          className="popover-arrow"
          style={{
            left: pos.arrowLeft,
            ...(pos.placement === "top" ? { bottom: -5 } : { top: -5 }),
          }}
        />
      )}
    </div>,
    document.body
  );
}
