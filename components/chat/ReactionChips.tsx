"use client";
import React from "react";
import type { MessageReaction } from "@/lib/chat-format";

/**
 * The reaction tallies rendered under a message bubble.
 *
 * Placement is the important part: the chips are laid out *inside* the message
 * row and wrap within the bubble's own max-width, so a message with eight
 * different reactions grows downwards instead of pushing the bubble sideways
 * out of the thread. They align with the bubble's edge — right for your own
 * messages, left for received ones.
 */
export function ReactionChips({
  reactions,
  mine,
  onToggle,
}: {
  reactions: MessageReaction[];
  /** True when this is one of my own (right-aligned) messages. */
  mine: boolean;
  onToggle: (emoji: string) => void;
}) {
  if (reactions.length === 0) return null;

  return (
    <div className={`reaction-chips ${mine ? "justify-end" : "justify-start"}`}>
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          onClick={() => onToggle(r.emoji)}
          aria-pressed={r.mine}
          aria-label={`${r.emoji} ${r.count} ${r.count === 1 ? "reaction" : "reactions"}${
            r.mine ? ", including yours" : ""
          }`}
          className={`reaction-chip ${r.mine ? "is-mine" : ""}`}
        >
          <span className="emoji-glyph reaction-chip-emoji">{r.emoji}</span>
          <span className="reaction-chip-count">{r.count}</span>
        </button>
      ))}
    </div>
  );
}
