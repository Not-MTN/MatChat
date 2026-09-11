"use client";
import { useEffect } from "react";

/**
 * Land on one message from outside the thread.
 *
 * A search result — or anything else the shell can name a message for — has to
 * arrive *on* that message, not at the newest one with the reader left to find
 * it. ChatWindow already has the jump (scroll, splice in the neighbourhood when
 * the row is outside the loaded window, flash it); this is only the wiring that
 * lets a prop ask for it.
 *
 * It lives here rather than inline because ChatWindow is at its line budget, and
 * because the one subtlety involved is worth writing down somewhere with room:
 *
 * The request carries a `token` alongside the id. Tapping the same search result
 * twice has to scroll to it twice, and an unchanged prop would not re-fire this
 * effect — so the second tap would silently do nothing, which reads as a broken
 * result list rather than as a no-op. The shell bumps the token per request.
 */
export function useJumpRequest(
  jumpRequest: { messageId: string; token: number } | null | undefined,
  jumpToMessage: (messageId: string) => void | Promise<void>
): void {
  useEffect(() => {
    if (!jumpRequest) return;
    void jumpToMessage(jumpRequest.messageId);
  }, [jumpRequest, jumpToMessage]);
}
