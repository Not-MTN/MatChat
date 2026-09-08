"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Bubble } from "@/components/chat/MessageList";
import { UndoSendBar } from "./UndoSendBar";
import { QUICK_REACTIONS } from "@/lib/emoji-data";
import { useThread } from "@/lib/chat-queries";
import type { MessageRow } from "@/lib/chat-format";

/**
 * One thread: the message it grew from, the replies under it, and a composer that
 * posts into it.
 *
 * WHY A PANEL AND NOT A ROUTE — a thread is a temporary reading context inside a
 * conversation, the same as a reply preview or a profile sheet. Making it a URL means
 * navigating away from the chat, losing the scroll position you came from, and
 * inventing a page whose only content is a slice of the page you were already on.
 *
 * The bubbles are the real `Bubble`, so a reply in a thread looks and behaves like
 * that message anywhere else — media, polls, location pins, delivery marks, edited
 * and deleted states. What the panel does NOT carry is ChatWindow's hover menu (pin,
 * edit, report, forward): those popovers are anchored by message id, and the same id
 * is on screen twice with a panel open, so they would open on the copy hidden behind
 * it. "Open in chat" hands the row back to the line, where that menu works.
 *
 * Reactions are the exception, and they are here on purpose: acknowledging a reply
 * without derailing the thread is the most-used thing in a threaded chat, and toggling
 * a reaction is one mutation with no popover to anchor.
 */
export function ThreadPanel({
  chatId,
  rootId,
  currentUserId,
  memberUsernames,
  group,
  focusMessageId,
  onClose,
  onSend,
  undo,
  onUndo,
  onReact,
  onOpenInChat,
  onRequestDelete,
}: {
  chatId: string;
  rootId: string;
  currentUserId?: string;
  /** For @mention highlighting — the same set the line uses. */
  memberUsernames: Set<string>;
  /** Multi-person chat, which changes only how sender names are shown. */
  group: boolean;
  /** A reply the panel should scroll to and flash once it is loaded. */
  focusMessageId?: string | null;
  onClose: () => void;
  /** Posts into this thread. Owned by ChatWindow, so retry and idempotency stay one path. */
  onSend: (content: string, replyToId: string | null) => void;
  /**
   * A reply the sender has committed to but not released, because an undo window is
   * open. The chat's own strip is behind this modal, so the panel has to show it —
   * otherwise a reply sent from a thread would wait in silence with no way back.
   */
  undo?: { label: string; secondsLeft: number } | null;
  onUndo?: () => void;
  onReact: (messageId: string, emoji: string) => void;
  onOpenInChat: (messageId: string) => void;
  onRequestDelete: (message: MessageRow) => void;
}) {
  const { data: page, isLoading, isError, loadOlderReplies } = useThread(chatId, rootId);
  const [draft, setDraft] = useState("");
  const [quoting, setQuoting] = useState<MessageRow | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const replies = page?.replies ?? [];
  const hasOlder = !!page && page.replies.length < page.total;
  const [loadingOlder, setLoadingOlder] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, [rootId]);

  // Arriving from a jump (a search result, a push notification, a quoted reply):
  // scroll to that reply once it is actually in the DOM.
  const focusOnce = useRef<string | null>(null);
  useEffect(() => {
    if (!focusMessageId || focusOnce.current === focusMessageId) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${focusMessageId}"]`
    );
    if (!el) return;
    focusOnce.current = focusMessageId;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusMessageId, replies.length]);

  const submit = useCallback(() => {
    const content = draft.trim();
    if (!content) return;
    onSend(content, quoting?.id ?? null);
    setDraft("");
    setQuoting(null);
  }, [draft, onSend, quoting]);

  const loadOlder = useCallback(async () => {
    setLoadingOlder(true);
    try {
      await loadOlderReplies();
    } finally {
      setLoadingOlder(false);
    }
  }, [loadOlderReplies]);

  const title = useMemo(() => {
    if (!page) return "Thread";
    const n = page.total;
    return n === 0 ? "Thread · no replies yet" : `Thread · ${n} ${n === 1 ? "reply" : "replies"}`;
  }, [page]);

  return (
    <Modal open onClose={onClose} size="lg">
      <div className="flex max-h-[86vh] w-full flex-col overflow-hidden">
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold text-ink">{title}</h2>
          <button
            type="button"
            onClick={() => onOpenInChat(rootId)}
            className="rounded-lg px-2 py-1 text-[12.5px] font-semibold text-mist hover:bg-hover-2 hover:text-ink"
          >
            Open in chat
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close thread"
            className="rounded-lg px-2 py-1 text-[15px] leading-none text-mist hover:bg-hover-2 hover:text-ink"
          >
            ✕
          </button>
        </header>

        <div ref={listRef} className="mc-scroll flex-1 overflow-y-auto px-4 py-3">
          {isLoading && !page ? <p className="text-[13px] text-mist">Loading thread…</p> : null}
          {isError ? (
            <p className="text-[13px] text-mist">
              This thread could not be loaded. It may have been deleted, or you may no longer
              be in the chat.
            </p>
          ) : null}

          {page ? (
            <>
              <Row
                message={page.root}
                currentUserId={currentUserId}
                memberUsernames={memberUsernames}
                group={group}
                isRoot
                onReact={onReact}
                onOpenInChat={onOpenInChat}
                onQuote={setQuoting}
                onRequestDelete={onRequestDelete}
              />
              {hasOlder ? (
                <button
                  type="button"
                  onClick={loadOlder}
                  disabled={loadingOlder}
                  className="mx-auto mt-2 block rounded-full px-3 py-1 text-[12.5px] font-semibold text-mist hover:bg-hover-2 hover:text-ink disabled:opacity-50"
                >
                  {loadingOlder
                    ? "Loading…"
                    : `${page.total - page.replies.length} earlier ${
                        page.total - page.replies.length === 1 ? "reply" : "replies"
                      }`}
                </button>
              ) : null}
              {replies.length === 0 ? (
                <p className="mt-3 text-[13px] italic text-mist">
                  No replies yet — you can be the first.
                </p>
              ) : (
                replies.map((m) => (
                  <Row
                    key={m.id}
                    message={m}
                    currentUserId={currentUserId}
                    memberUsernames={memberUsernames}
                    group={group}
                    focused={focusMessageId === m.id}
                    onReact={onReact}
                    onOpenInChat={onOpenInChat}
                    onQuote={setQuoting}
                    onRequestDelete={onRequestDelete}
                  />
                ))
              )}
            </>
          ) : null}
        </div>

        <footer className="border-t border-line px-3 py-2.5">
          <UndoSendBar pending={undo ?? null} onUndo={onUndo ?? (() => undefined)} />
          {quoting ? (
            <div className="mb-1.5 flex items-center gap-2 rounded-xl bg-hover-2 px-2 py-1 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate text-mist">
                Replying to{" "}
                <span className="font-semibold text-ink">
                  {quoting.senderName || quoting.senderUsername || "them"}
                </span>
                {quoting.content ? `: ${quoting.content.slice(0, 60)}` : ""}
              </span>
              <button
                type="button"
                onClick={() => setQuoting(null)}
                aria-label="Cancel reply"
                className="text-mist hover:text-ink"
              >
                ✕
              </button>
            </div>
          ) : null}
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              rows={1}
              placeholder="Reply in thread…"
              aria-label="Reply in thread"
              className="mc-input max-h-32 min-h-[38px] flex-1 resize-none py-2 text-[14.5px]"
            />
            <button
              type="button"
              onClick={submit}
              disabled={!draft.trim()}
              className="h-[38px] shrink-0 rounded-xl bg-accent px-3.5 text-[13.5px] font-semibold text-white disabled:opacity-40"
            >
              Send
            </button>
          </div>
        </footer>
      </div>
    </Modal>
  );
}

/**
 * A row inside the panel: the bubble plus the handful of actions that work without a
 * shared popover state. `group-hover` keeps the strip invisible until the pointer is
 * on the row, because a wall of icons next to every message is how a thread starts
 * looking like a toolbar.
 */
function Row({
  message,
  currentUserId,
  memberUsernames,
  group,
  isRoot,
  focused,
  onReact,
  onOpenInChat,
  onQuote,
  onRequestDelete,
}: {
  message: MessageRow;
  currentUserId?: string;
  memberUsernames: Set<string>;
  group: boolean;
  isRoot?: boolean;
  focused?: boolean;
  onReact: (messageId: string, emoji: string) => void;
  onOpenInChat: (messageId: string) => void;
  onQuote: (message: MessageRow) => void;
  onRequestDelete: (message: MessageRow) => void;
}) {
  const mine = !!currentUserId && message.senderId === currentUserId;
  const reactions = message.reactions ?? [];
  const quick = QUICK_REACTIONS.slice(0, 3);

  return (
    <div
      data-thread-row={message.id}
      className={`group/row flex items-end gap-1 rounded-2xl px-1 py-0.5 ${
        focused ? "bg-accent/10 ring-1 ring-accent/40" : ""
      }`}
    >
      <div className="min-w-0 flex-1">
        {isRoot ? (
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-mist">
            Thread started by {message.senderName || message.senderUsername || "someone"}
          </div>
        ) : null}
        <Bubble
          message={message}
          mine={mine}
          group={group}
          createdAt={message.createdAt}
          editedAt={message.editedAt}
          top
          continuesBelow={false}
          reactActive={false}
          moreActive={false}
          showActions={false}
          onToggleReactionPicker={() => {}}
          onToggleMoreMenu={() => {}}
          onReact={onReact}
          onJumpToMessage={onOpenInChat}
          onRetry={() => {}}
          memberUsernames={memberUsernames}
          onMention={() => {}}
          onHashtag={() => {}}
          selectable={false}
          selected={false}
          onToggleSelect={() => {}}
        />
      </div>

      <div className="mb-1 flex shrink-0 flex-col items-end gap-1">
        <div className="flex gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
          {quick.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => onReact(message.id, emoji)}
              aria-label={`React ${emoji}`}
              title={`React ${emoji}`}
              className="h-6 w-6 rounded-full text-[13px] leading-6 hover:bg-hover-2"
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onQuote(message)}
            aria-label="Reply to this in the thread"
            title="Reply to this"
            className="h-6 w-6 rounded-full text-[13px] leading-6 text-mist hover:bg-hover-2 hover:text-ink"
          >
            ↩
          </button>
          <button
            type="button"
            onClick={() => onOpenInChat(message.id)}
            aria-label="Open this message in the chat"
            title="Open in chat"
            className="h-6 w-6 rounded-full text-[13px] leading-6 text-mist hover:bg-hover-2 hover:text-ink"
          >
            ⤢
          </button>
          {mine && !message.deletedAt ? (
            <button
              type="button"
              onClick={() => onRequestDelete(message)}
              aria-label="Delete this message"
              title="Delete"
              className="h-6 w-6 rounded-full text-[13px] leading-6 text-mist hover:bg-hover-2 hover:text-danger"
            >
              🗑
            </button>
          ) : null}
        </div>
        {reactions.length > 0 ? <span className="sr-only">{reactions.length} reactions</span> : null}
      </div>
    </div>
  );
}
