"use client";

import { useCallback, useMemo, useState } from "react";
import type { MessageRow } from "@/lib/chat-format";

/**
 * Bulk-selection state for the message thread ("tick several, then forward /
 * copy / delete them").
 *
 * Extracted from ChatWindow.tsx in Phase 12. It was five interleaved pieces of
 * state and logic sitting among ~35 other hooks, which made it hard to see that
 * the pieces belong together — and easy to miss the chat-switch reset below.
 *
 * The returned `toggleSelect` and `clearSelection` are referentially stable, so
 * they can be handed to the memoized message list without defeating its memo.
 */
export interface MessageSelection {
  /** Ids ticked for a bulk action. Empty = normal (non-selecting) mode. */
  selectedIds: Set<string>;
  /** True once anything is ticked; the UI switches to selection mode. */
  selectable: boolean;
  /** The selected rows, in thread order. */
  selectedMessages: MessageRow[];
  toggleSelect: (messageId: string) => void;
  clearSelection: () => void;
  /** Begin a selection with exactly this message (the "Select" menu action). */
  selectOnly: (messageId: string) => void;
  /** The same, from a long press on the message itself. */
  selectFromHold: (messageId: string) => void;
}

export function useMessageSelection(
  chatId: string,
  messages: MessageRow[]
): MessageSelection {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const selectable = selectedIds.size > 0;

  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(m.id)),
    [messages, selectedIds]
  );

  const toggleSelect = useCallback((messageId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const selectOnly = useCallback((messageId: string) => {
    setSelectedIds(new Set([messageId]));
  }, []);

  /**
   * Long-press entry point: identical destination to the menu's "Select",
   * minus three taps.
   *
   * It buzzes where the platform allows it, because a hold is otherwise
   * silent — and a gesture that worked must not feel the same as one that did
   * nothing. Guarded because iOS Safari has no vibrate.
   */
  const selectFromHold = useCallback((messageId: string) => {
    setSelectedIds(new Set([messageId]));
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(12);
    }
  }, []);

  // Leaving the conversation must not carry a selection into the next one —
  // otherwise ids from the previous chat stay ticked and a bulk delete would
  // act on messages the user can no longer see. Done as a render-phase reset
  // (the documented React pattern for "adjust state when a prop changes")
  // rather than an effect, which would render one frame with stale selection.
  const [selectionChatId, setSelectionChatId] = useState(chatId);
  if (selectionChatId !== chatId) {
    setSelectionChatId(chatId);
    if (selectedIds.size > 0) setSelectedIds(new Set());
  }

  return {
    selectedIds,
    selectable,
    selectedMessages,
    toggleSelect,
    clearSelection,
    selectOnly,
    selectFromHold,
  };
}
