"use client";
import React from "react";
import { Close } from "./icons";
import { previewText } from "./MessageList";

/** What the strip can describe: a reply target or the message being edited. */
type Quoted = Parameters<typeof previewText>[0];

/**
 * The strip above the composer saying what you are replying to — or what you are
 * editing, which is the same shape with a different verb.
 *
 * One component for the two because they were the same 20 lines of JSX twice in
 * ChatWindow with slightly different wording, which is how "cancel" ended up
 * clearing one mode and leaving the other. The label and the target row are passed
 * in, so the caller decides what the strip means.
 */
export function ComposerQuote({
  label,
  message,
  onCancel,
}: {
  label: string;
  message: Quoted;
  onCancel: () => void;
}) {
  return (
    <div className="mb-1.5 flex items-center gap-2 rounded-2xl border border-line/60 bg-pop/90 px-3 py-2 text-start shadow-sm backdrop-blur-sm">
      <span className="h-8 w-1 rounded-full bg-accent" />
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-accent">{label}</span>
        <span className="block truncate text-sm text-mist">{previewText(message)}</span>
      </span>
      <button
        onClick={onCancel}
        aria-label="Cancel reply or edit"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
      >
        <Close />
      </button>
    </div>
  );
}
