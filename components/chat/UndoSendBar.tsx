"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React from "react";

/**
 * The strip above the composer: this send has not gone out yet, and Undo means it
 * never will.
 *
 * It says "Sending", not "Sent", because that is the truth the countdown is
 * standing in for — and it is the whole reason the strip exists at all. A
 * confirmation that lies about when a message left the device is how an undo
 * feature becomes a support ticket.
 *
 * No ARIA live region on the countdown, deliberately: a node that announces
 * itself four times a second is not a courtesy to a screen reader, it is a
 * fire alarm. The Undo button is a normal focusable control, which is the part
 * that needs to be reachable.
 */
export function UndoSendBar({
  pending,
  onUndo,
  onSendNow,
}: {
  pending: { label: string; secondsLeft: number } | null;
  onUndo: () => void;
  onSendNow?: () => void;
}) {
  if (!pending) return null;
  return (
    <div className="mc-toast-in mb-1.5 flex items-center gap-2 rounded-2xl border border-line/60 bg-pop/90 px-3 py-2 text-start shadow-sm backdrop-blur-xl">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-mist">
          Sending “{pending.label}” in {pending.secondsLeft}s
        </span>
        <span className="block text-xs text-fog"><PersianText text={"Nothing has left this device yet."} /></span>
      </span>
      {onSendNow ? (
        <button
          type="button"
          data-undo="send-now"
          onClick={onSendNow}
          className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <PersianText text={"Send now"} />
        </button>
      ) : null}
      <button
        type="button"
        data-undo="cancel"
        onClick={onUndo}
        className="shrink-0 rounded-full bg-accent/15 px-3 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/25"
      >
        <PersianText text={"Undo"} />
      </button>
    </div>
  );
}
