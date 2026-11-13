"use client";
import React from "react";
import { Skeleton } from "@/components/ui/Field";

/**
 * Skeleton rows for a loading list of people or chats.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * Half the app answered "still loading" with a centred sentence — "Loading
 * contacts…", "Loading channels…" — in a panel that already knows exactly what
 * it is about to draw. The sentence is slower to read than the shape of the
 * rows it replaces, it makes the panel jump when the data lands, and it looks
 * like an error whenever the network is merely ordinary.
 *
 * A skeleton is not a spinner with extra steps: it occupies the same geometry
 * as the real rows, so nothing moves when the data arrives. That is the whole
 * trick, and it only works if the row here matches the row there — so the sizes
 * (42 px avatar, two text lines) are the ones the contacts and channel lists
 * actually use.
 *
 * `aria-busy` is on the container and the bars are `aria-hidden`, so a screen
 * reader hears "loading" once instead of a dozen empty strings.
 */
export function RowSkeletonList({
  rows = 6,
  avatarSize = 42,
  className = "",
}: {
  rows?: number;
  avatarSize?: number;
  className?: string;
}) {
  return (
    <div aria-busy="true" className={`px-1 py-1 ${className}`}>
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-2" aria-hidden="true">
          <span
            className="skel block shrink-0 rounded-full"
            style={{ width: avatarSize, height: avatarSize }}
          />
          <span className="min-w-0 flex-1">
            {/* Two lines, at widths real names settle at, so the swap does not
                read as a reflow. The second line is deliberately shorter. */}
            <Skeleton className="h-3 w-[42%]" rounded="sm" />
            <Skeleton className="mt-2 h-2.5 w-[68%]" rounded="sm" />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The same idea for a list of short text lines — a device list, a history, an
 * invite list. No avatar: a circle there would promise something the real rows
 * do not have.
 */
export function LineSkeletonList({
  rows = 4,
  className = "",
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div aria-busy="true" className={`space-y-3 px-1 py-2 ${className}`}>
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="space-y-1.5" aria-hidden="true">
          {/* Descending widths: a list of identical bars reads as a barcode. */}
          <Skeleton className="h-3" rounded="sm" />
          <Skeleton className="h-2.5 w-[58%]" rounded="sm" />
        </div>
      ))}
    </div>
  );
}

/**
 * A grid of tiles — the media library, a sticker pack, the games hub. Square,
 * because that is what the real tiles are.
 */
export function TileSkeletonGrid({
  rows = 6,
  className = "",
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      aria-busy="true"
      className={`grid grid-cols-3 gap-2 px-1 py-2 sm:grid-cols-4 ${className}`}
    >
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="skel block aspect-square rounded-[var(--radius-md)]" aria-hidden="true" />
      ))}
    </div>
  );
}
