"use client";
import { useCallback, useState, type RefObject } from "react";
import { toast } from "sonner";
import type { MessageRow } from "@/lib/chat-format";
import type { SendMessageInput } from "@/lib/chat-queries";

/**
 * Getting to a message, and holding the thread it lives in open.
 *
 * Both halves are one concern: "show me that one". A top-level message is a scroll in
 * the chat line; a thread reply is not in that page at all (the line asks the server
 * for roots only), so reaching it means opening its thread and landing on the row.
 * Splitting those across two components would mean each of them re-deriving which
 * case it is in — and the version where a search result for a reply says "couldn't
 * find that message" for a message that plainly exists is the bug that follows.
 *
 * It is a hook rather than lines in ChatWindow for the file-size reason, and it owns
 * the open-thread state for the coupling reason: the jump is the other entry point
 * into the panel, alongside a bubble's chip and a message's menu.
 */
export function useThreadNav({
  chatId,
  scrollRef,
  loadMessageContext,
  mutateMessage,
  stickToBottom,
}: {
  chatId: string;
  /** The scrolling element the target row is found in and brought into view in. */
  scrollRef: RefObject<HTMLElement | null>;
  /** Fetch a message plus its context; resolves to the row, or null when unseen. */
  loadMessageContext: (messageId: string) => Promise<MessageRow | null>;
  /** `useSendMessage().mutate`, which react-query keeps referentially stable. */
  mutateMessage: (input: SendMessageInput) => void;
  stickToBottom: () => void;
}) {
  /**
   * The open thread, and the reply inside it to land on. `focusId` is what makes a
   * jump from search or a notification arrive *in* the thread at the right row
   * instead of dumping the reader back in the line with a panel they did not ask for.
   */
  const [thread, setThread] = useState<{ rootId: string; focusId: string | null } | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);

  const openThread = useCallback((rootId: string, focusId: string | null = null) => {
    setThread({ rootId, focusId });
  }, []);
  const closeThread = useCallback(() => setThread(null), []);
  const clearHighlight = useCallback(() => setHighlightedMessageId(null), []);

  const flash = useCallback((messageId: string) => {
    setHighlightedMessageId(messageId);
    window.setTimeout(
      () => setHighlightedMessageId((current) => (current === messageId ? null : current)),
      1400
    );
  }, []);

  const jumpToMessage = useCallback(
    async (messageId: string) => {
      const find = () =>
        scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);

      let el = find();
      if (!el) {
        const loaded = await loadMessageContext(messageId);
        if (!loaded) {
          toast("Couldn't find that message");
          return;
        }
        if (loaded.parentMessageId) {
          openThread(loaded.parentMessageId, messageId);
          return;
        }
        // Let React paint the spliced-in rows before looking for the node.
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
        el = find();
        if (!el) return;
      }

      el.scrollIntoView({ block: "center", behavior: "smooth" });
      flash(messageId);
    },
    [flash, loadMessageContext, openThread, scrollRef]
  );

  /**
   * The thread panel's composer, going through the SAME mutation as the main one.
   *
   * A second send path would be a second set of bugs — optimistic row, idempotency
   * key, retry-on-tap, read-your-own-write merging — so this only adds the thread
   * link and leaves the rest to `useSendMessage`, which already knows that a row with
   * a `parentMessageId` belongs on the thread page rather than in the line.
   */
  const sendFromThread = useCallback(
    (content: string, replyToId: string | null) => {
      if (!thread) return;
      mutateMessage({
        content,
        parentMessageId: thread.rootId,
        replyToId,
        clientKey: crypto.randomUUID(),
      });
      requestAnimationFrame(stickToBottom);
    },
    [mutateMessage, stickToBottom, thread]
  );

  return {
    thread,
    /** Whether a thread is open — Escape unwinds one layer at a time, so it asks. */
    threadOpen: !!thread,
    openThread,
    closeThread,
    sendFromThread,
    jumpToMessage,
    highlightedMessageId,
    clearHighlight,
    chatId,
  };
}
