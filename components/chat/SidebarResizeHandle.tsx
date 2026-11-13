"use client";
import React, { useEffect, useRef, useState } from "react";

const KEY = "matchat:sidebar-width";
export const MIN_SIDEBAR_WIDTH = 260;
export const MAX_SIDEBAR_WIDTH = 480;
export function clampSidebarWidth(width: number, viewport: number): number {
  const max = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, viewport - 320));
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(max, Number.isFinite(width) ? width : 340)));
}

export function useSidebarWidth() {
  const [width, setWidth] = useState(340);
  useEffect(() => {
    let initial = 340;
    try { const saved = localStorage.getItem(KEY); if (saved !== null) initial = Number(saved); } catch { /* storage unavailable */ }
    // Hydration must start with the same server/client default.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWidth(clampSidebarWidth(initial, window.innerWidth));
    const onResize = () => setWidth((current) => clampSidebarWidth(current, window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const change = (next: number) => {
    const value = clampSidebarWidth(next, window.innerWidth);
    setWidth(value);
    try { localStorage.setItem(KEY, String(value)); } catch { /* preference is optional */ }
  };
  return { width, change };
}

/** Keyboard-operable splitter; physical drag direction follows the document direction. */
export function SidebarResizeHandle({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const drag = useRef<{ x: number; width: number; direction: number } | null>(null);
  return <div role="separator" aria-label="Resize chat list" aria-orientation="vertical" aria-valuemin={MIN_SIDEBAR_WIDTH} aria-valuemax={MAX_SIDEBAR_WIDTH} aria-valuenow={width} tabIndex={0}
    className="group relative hidden h-full w-3 shrink-0 cursor-col-resize touch-none bg-panel before:absolute before:inset-y-0 before:-inset-x-4 before:content-[''] md:block focus-visible:outline-2 focus-visible:outline-accent"
    onPointerDown={(e) => { if (e.button !== 0) return; drag.current = { x: e.clientX, width, direction: getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1 }; e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={(e) => { if (drag.current) onChange(drag.current.width + (e.clientX - drag.current.x) * drag.current.direction); }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onKeyDown={(e) => { const direction = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1; if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); onChange(width + (e.key === "ArrowRight" ? 10 : -10) * direction); } else if (e.key === "Home" || e.key === "End") { e.preventDefault(); onChange(e.key === "Home" ? MIN_SIDEBAR_WIDTH : MAX_SIDEBAR_WIDTH); } }}>
    <span aria-hidden="true" className="absolute inset-y-0 start-1/2 w-px bg-line transition-colors group-hover:bg-accent group-focus-visible:bg-accent" />
  </div>;
}
