"use client";
import React from "react";

/**
 * Shaped placeholders while a thread loads.
 *
 * A cold open used to paint an empty window and then pop the messages in, which
 * on a slow network reads as "this chat is broken" rather than "this chat is
 * loading". Five grey bubbles in the incoming/outgoing cadence say the same
 * thing in the shape of the answer, and cost nothing: no data, no images.
 *
 * It lives beside ChatWindow rather than inside it because ChatWindow has a
 * line-count budget in ui-verify — the file is meant to be a shell, and every
 * "just one more small component" is how it got to 2,700 lines the first time.
 */
export function ThreadSkeleton() {
  const rows = [
    { w: "w-40", mine: false },
    { w: "w-56", mine: false },
    { w: "w-44", mine: true },
    { w: "w-32", mine: true },
    { w: "w-52", mine: false },
  ];
  return (
    <div className="flex flex-col gap-2 py-2" aria-hidden="true" data-thread-skeleton="">
      {rows.map((row, i) => (
        <div key={i} className={`flex ${row.mine ? "justify-end" : "justify-start"}`}>
          <span className={`skel h-9 rounded-[var(--radius-md)] ${row.w}`} />
        </div>
      ))}
    </div>
  );
}
