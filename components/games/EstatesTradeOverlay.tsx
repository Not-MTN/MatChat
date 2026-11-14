"use client";
import React, { useEffect, useRef } from "react";

/** The trade surface owns keyboard focus until the offer is answered or closed. */
export function TradeOverlay({ label, testId, children }: { label: string; testId?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => { previous?.focus(); };
  }, []);
  return <div ref={ref} tabIndex={-1} className="estates-overlay" data-testid={testId} role="dialog" aria-modal="true" aria-label={label}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? []);
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0]!; const last = items[items.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}>{children}</div>;
}
