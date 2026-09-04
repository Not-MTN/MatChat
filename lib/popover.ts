/**
 * Pure geometry for anchored floating panels (the reaction bar, the emoji
 * picker, message menus).
 *
 * This module exists because "the bar goes outside of the box" is a geometry
 * bug, not a styling one: a popover anchored to a message bubble near the right
 * edge, the top of the thread, or on a narrow phone will overflow the viewport
 * unless its position is clamped and, when there is no room, flipped to the
 * other side of the anchor.
 *
 * Keeping it here — free of React and of the DOM — means the rules can be
 * exercised by `npm run verify` instead of only being discovered by scrolling to
 * the first message on a small screen.
 */

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Placement = "top" | "bottom";

export interface PlacementResult {
  top: number;
  left: number;
  placement: Placement;
  /**
   * Horizontal offset (px) from the popover's left edge to the anchor's centre,
   * already clamped to the popover. Use it to point an arrow/tail at the anchor
   * even after the panel has been pushed sideways to stay on screen.
   */
  arrowLeft: number;
}

export interface PlaceOptions {
  /** The element the panel points at, in viewport coordinates. */
  anchor: Box;
  /** Measured size of the floating panel. */
  content: Size;
  /** Usually { width: innerWidth, height: innerHeight }. */
  viewport: Size;
  /** Space between anchor and panel. */
  gap?: number;
  /** Minimum distance kept from every viewport edge. */
  margin?: number;
  /** Side to try first. Falls back to the other one when it does not fit. */
  prefer?: Placement;
  /**
   * Horizontal alignment relative to the anchor before clamping:
   *   center → panel centred on the anchor (reaction bars)
   *   start  → panel's left edge at the anchor's left edge (menus)
   *   end    → panel's right edge at the anchor's right edge
   */
  align?: "center" | "start" | "end";
}

/** Clamp `value` into [min, max], tolerating an inverted range. */
export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Position a floating panel next to an anchor so that it is always fully
 * visible: flipped when the preferred side has no room, clamped horizontally,
 * and — when the panel is simply taller than the viewport — pinned to the top
 * margin rather than allowed to run off the bottom.
 */
export function placeAnchored({
  anchor,
  content,
  viewport,
  gap = 8,
  margin = 8,
  prefer = "top",
  align = "center",
}: PlaceOptions): PlacementResult {
  // ── Vertical: try the preferred side, flip when it does not fit ────────────
  const spaceAbove = anchor.top - margin;
  const spaceBelow = viewport.height - (anchor.top + anchor.height) - margin;
  const needed = content.height + gap;

  let placement: Placement = prefer;
  if (prefer === "top" && spaceAbove < needed && spaceBelow >= needed) placement = "bottom";
  if (prefer === "bottom" && spaceBelow < needed && spaceAbove >= needed) placement = "top";

  // Neither side fits (very short viewport): keep the side with more room.
  if (
    (placement === "top" && spaceAbove < needed) ||
    (placement === "bottom" && spaceBelow < needed)
  ) {
    placement = spaceAbove > spaceBelow ? "top" : "bottom";
  }

  const rawTop =
    placement === "top"
      ? anchor.top - gap - content.height
      : anchor.top + anchor.height + gap;

  const top = clamp(rawTop, margin, Math.max(margin, viewport.height - content.height - margin));

  // ── Horizontal: align, then clamp inside the viewport ─────────────────────
  const rawLeft =
    align === "start"
      ? anchor.left
      : align === "end"
        ? anchor.left + anchor.width - content.width
        : anchor.left + anchor.width / 2 - content.width / 2;

  const left = clamp(rawLeft, margin, Math.max(margin, viewport.width - content.width - margin));

  // Arrow stays on the anchor even though the panel moved.
  const anchorCentre = anchor.left + anchor.width / 2;
  const arrowLeft = clamp(anchorCentre - left, 14, Math.max(14, content.width - 14));

  return { top, left, placement, arrowLeft };
}
