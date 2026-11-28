"use client";
import { useCallback, useState, type RefObject } from "react";
import { toastInfo } from "@/lib/ui-toast";
import type { MessageRow } from "@/lib/chat-format";

/** Load missing history, reveal virtual rows, then highlight the target. */
export function useMessageJump(scrollRef: RefObject<HTMLDivElement | null>,
  virtualRef: RefObject<{ scrollToMessage: (id: string) => boolean } | null>,
  loadMessageContext: (id: string) => Promise<MessageRow | null>) {
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const clearHighlight = useCallback(() => setHighlightedMessageId(null), []);
  const jumpToMessage = useCallback(async (messageId: string) => {
    const find = () => scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    const reveal = async () => {
      let node = find();
      if (!node && virtualRef.current?.scrollToMessage(messageId)) {
        for (let i = 0; i < 6 && !node; i++) {
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
          node = find();
        }
      }
      return node;
    };
    let el = await reveal();
    if (!el) {
      const loaded = await loadMessageContext(messageId);
      if (!loaded) { toastInfo("Couldn't find that message"); return; }
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      el = await reveal();
      if (!el) return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlightedMessageId(messageId);
    window.setTimeout(() => setHighlightedMessageId((current) => current === messageId ? null : current), 1400);
  }, [loadMessageContext, scrollRef, virtualRef]);
  return { highlightedMessageId, clearHighlight, jumpToMessage };
}
