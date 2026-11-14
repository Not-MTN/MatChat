"use client";
import React from "react";

/**
 * An upload's progress as a ring (4.21).
 *
 * The bar below it already says how far along the transfer is; the ring is the
 * part you can read from across the room, and it is what makes the ✕ beside it
 * legible as "stop this one" rather than "close this notice".
 */
export function UploadRing({ fraction }: { fraction: number }) {
  const r = 13;
  const circumference = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, fraction));
  return (
    <span className="relative flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 34 34" className="-rotate-90">
        <circle cx="17" cy="17" r={r} fill="none" stroke="var(--color-pressed)" strokeWidth="3" />
        <circle
          cx="17"
          cy="17"
          r={r}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct)}
          style={{ transition: "stroke-dashoffset 150ms ease-out" }}
        />
      </svg>
    </span>
  );
}

export function XGlyphMini() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
