"use client";
import { useEffect } from "react";
import { sounds } from "@/lib/sounds";

/**
 * The quietest tone in the vocabulary, on the one event it belongs to: arriving
 * in a conversation.
 *
 * Keyed on the chat rather than on mount, so switching between two threads is
 * the event and a re-render of the same one is not. It is its own hook for a
 * duller reason than usual: `ChatWindow` has a hard line budget, and a four-line
 * effect there costs a four-line cut somewhere else.
 */
export function useThreadOpenTone(chatId: string | null | undefined): void {
  useEffect(() => {
    if (!chatId) return;
    sounds.open();
  }, [chatId]);
}
