"use client";
import React, { useRef, useState } from "react";
import { Popover } from "@/components/ui/Popover";
import { EmojiPicker } from "@/components/chat/EmojiPicker";
import { QUICK_REACTIONS } from "@/lib/emoji";
import type { MessageReaction } from "@/lib/chat-format";

/**
 * The quick-reaction bar shown when a message is long-pressed / hovered.
 *
 * Rendered through Popover, so it lives on document.body and can never be
 * clipped by the bubble or by the scrolling thread — the bug this replaces.
 * The row scrolls horizontally on very narrow phones instead of wrapping into
 * an awkward second line, and a trailing "+" opens the full categorised picker.
 */
export function ReactionBar({
  open,
  anchorRef,
  onClose,
  onPick,
  active,
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onPick: (emoji: string) => void;
  /** Reactions I have already given, so those buttons render as selected. */
  active: MessageReaction[];
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const mine = new Set(active.filter((r) => r.mine).map((r) => r.emoji));

  const pick = (emoji: string) => {
    onPick(emoji);
    setPickerOpen(false);
    onClose();
  };

  return (
    <>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={() => {
          if (!pickerOpen) onClose();
        }}
        prefer="top"
        align="center"
        gap={8}
        margin={10}
        arrow
        label="React to message"
      >
        <div className="reaction-bar">
          <div className="reaction-bar-scroll">
            {QUICK_REACTIONS.map((emoji, i) => (
              <button
                key={emoji}
                type="button"
                onClick={() => pick(emoji)}
                aria-label={`React with ${emoji}`}
                aria-pressed={mine.has(emoji)}
                className={`reaction-bar-btn ${mine.has(emoji) ? "is-active" : ""}`}
                style={{ animationDelay: `${i * 22}ms` }}
              >
                <span className="emoji-glyph">{emoji}</span>
              </button>
            ))}
          </div>

          <span className="reaction-bar-divider" aria-hidden />

          <button
            ref={moreRef}
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            aria-label="More reactions"
            aria-expanded={pickerOpen}
            className={`reaction-bar-more ${pickerOpen ? "is-open" : ""}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
      </Popover>

      <EmojiPicker
        open={pickerOpen}
        anchorRef={moreRef}
        onClose={() => setPickerOpen(false)}
        onPick={pick}
        prefer="top"
        align="end"
        title="Pick a reaction"
      />
    </>
  );
}
