"use client";

/**
 * Shared-element ("hero") transitions — DESIGN_BACKLOG 7.3: avatar → profile,
 * tile → viewer, row → conversation.
 *
 * The flight is plain FLIP on the Web Animations API: the SOURCE surface
 * captures the tapped element's rect at click time (captureHeroFrom), and the
 * TARGET animates that element from the captured rect into its own position as
 * it mounts (useHeroFlight). Two deliberate choices:
 *
 * 1. No framer-motion. The drag runtime stays pinned to PinnedReorderGroup
 *    (backlog 6.7) — a 280ms transform tween does not need it, and the
 *    sidebar chunk stays free of any animation runtime.
 * 2. Reduced motion is honoured before anything animates: the target simply
 *    appears, which is the correct shared-element behaviour when motion is off.
 */
import { useLayoutEffect, type RefObject } from "react";

export type HeroFrom = { x: number; y: number; width: number; height: number; at?: number };

/** Capture an element's viewport rect at the moment of the tap. */
export function captureHeroFrom(el: Element | null | undefined): HeroFrom | null {
  if (!el || typeof (el as HTMLElement).getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  // The capture time IS the contract with useHeroFlight: a flight belongs to
  // the tap that made it, not to whatever navigation happens to mount next.
  return { x: r.left, y: r.top, width: r.width, height: r.height, at: Date.now() };
}

/** A flight older than this is stale navigation, not the tap it belonged to. */
const HERO_TTL_MS = 2500;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Fly `ref`'s element from a captured rect into its natural position.
 * Call on the TARGET element (the profile's hero avatar, the viewer's media
 * frame, the conversation's header avatar). Each NEW `from` reference (one per
 * tap) flies once; a missing/zero rect, a disabled target, or reduced motion
 * renders the element in place — the transition is an enhancement, never a
 * requirement for seeing the thing. Targets that render late (after a query
 * resolves) are picked up by a short frame-retry, not by effect-order tricks.
 */
export function useHeroFlight(
  ref: RefObject<HTMLElement | null>,
  from: HeroFrom | null | undefined,
  enabled = true,
): void {
  useLayoutEffect(() => {
    if (!from || !enabled || prefersReducedMotion()) return;
    // Stale-rect guard: the hero belongs to one tap. If this target mounts
    // long after the capture (the user navigated elsewhere in between), the
    // flight would come from a stranger's position — render in place instead.
    if (from.at !== undefined && Date.now() - from.at > HERO_TTL_MS) return;
    let cancelled = false;
    let animation: Animation | null = null;
    let attempts = 0;
    const tryFlight = () => {
      if (cancelled) return;
      const el = ref.current;
      if (!el) {
        // The target renders when its data lands — wait for it, briefly.
        if (attempts++ < 60) requestAnimationFrame(tryFlight);
        return;
      }
      const to = el.getBoundingClientRect();
      if (to.width <= 0 || to.height <= 0) {
        if (attempts++ < 60) requestAnimationFrame(tryFlight);
        return;
      }
      const sx = from.width / to.width;
      const sy = from.height / to.height;
      const dx = from.x - to.left;
      const dy = from.y - to.top;
      el.style.transformOrigin = "top left";
      animation = el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.6 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 280, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
      const done = () => {
        el.style.transformOrigin = "";
      };
      animation.addEventListener("finish", done);
      animation.addEventListener("cancel", done);
    };
    tryFlight();
    return () => {
      cancelled = true;
      // Never leave a mid-flight transform stuck on an unmounting element.
      animation?.cancel();
    };
  }, [from, ref, enabled]);
}
