"use client";
import React from "react";
import { IconButton } from "@/components/ui/IconButton";
import { previewText } from "./MessageList";
import { PinMini, XMini } from "./icons";
import type { MessageRow } from "@/lib/chat-format";

/**
 * The pinned-message strip between the header and the thread, Telegram-style.
 *
 * Extracted from ChatWindow rather than left inline because it is a pure view of one
 * message with two callbacks — and because the pin already existed in the database
 * with nothing displaying it, which is the kind of thing a 2,000-line component hides:
 * the feature was written, the feature was unreachable, and no test could tell.
 *
 * The whole strip is the button (not a small "jump" link inside it), because that is
 * how the rest of the app's rows work and because the useful action is reading the
 * message, which is what tapping a preview of it means.
 */
export function PinnedBanner({
  message,
  canUnpin,
  onOpen,
  onUnpin,
}: {
  message: MessageRow;
  canUnpin: boolean;
  onOpen: () => void;
  onUnpin: () => void;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line/60 bg-panel/70 px-3 py-1.5 backdrop-blur-2xl sm:px-6">
      <span className="text-accent">
        <PinMini />
      </span>
      <button onClick={onOpen} className="min-w-0 flex-1 text-start">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-accent">
          Pinned message
        </span>
        <span className="block truncate text-[13px] text-mist">{previewText(message)}</span>
      </button>
      {canUnpin ? (
        <IconButton label="Unpin message" onClick={onUnpin}>
          <XMini />
        </IconButton>
      ) : null}
    </div>
  );
}
