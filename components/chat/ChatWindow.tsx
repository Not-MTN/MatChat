"use client";
import React, { useEffect, useRef, useState } from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, initials } from "@/lib/chat-format";
import { useMessages, useSendMessage } from "@/lib/chat-queries";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";

/**
 * Message thread for one chat.
 *
 * Messages come from useMessages(), which loads the most recent page once and
 * then polls with a keyset cursor, so new messages from the other person appear
 * without a reload. Sending splices the message into the cache immediately rather
 * than waiting for the next tick.
 */
export function ChatWindow({
  chatId,
  chat,
  currentUserId,
  onBack,
}: {
  chatId: string;
  chat: ChatSummary | null;
  currentUserId?: string;
  onBack?: () => void;
}) {
  const {
    data: messages = [],
    isLoading,
    isError,
    error,
  } = useMessages(chatId);

  const sendMessage = useSendMessage(chatId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");

  // Whether the user is pinned to the newest messages ("sticky bottom").
  // True when a thread opens, and when the user scrolls back to the bottom;
  // false once they scroll up to read history.
  const stickToBottomRef = useRef(true);

  // Opening a different chat resets the position to the bottom.
  useEffect(() => {
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatId]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // Follow new content (initial load, own sends, polled messages) only while
  // the user is at/near the bottom — never yank them down mid-history.
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, isLoading]);

  const submit = () => {
    const content = draft.trim();
    if (!content || sendMessage.isPending) return;

    // The send should be visible, even if the user was reading history.
    stickToBottomRef.current = true;
    sendMessage.mutate(content, {
      // Clear once the server accepts it — but only if the box still holds
      // exactly what was sent. If the user already started typing the next
      // message while this request was in flight, keep their newer draft
      // instead of wiping it (which silently dropped rapid-fire sends).
      onSuccess: () =>
        setDraft((current) => (current.trim() === content ? "" : current)),
      onError: (err) => console.error("send failed:", err),
    });
  };

  const title = chat ? chatTitle(chat) : "Chat";
  const subtitle = chat?.peer
    ? chat.peer.isOnline
      ? "Online"
      : chat.peer.lastSeen
        ? `Last seen ${formatWhen(chat.peer.lastSeen)}`
        : `@${chat.peer.username}`
    : chat?.name
      ? "Group"
      : "";

  return (
    <div className="flex flex-col h-full">
      <div className="h-14 border-b border-white/10 px-4 flex items-center gap-3 shrink-0">
        <button onClick={onBack} className="md:hidden" aria-label="Back to chats">
          ←
        </button>
        <div className="w-8 h-8 rounded-full bg-zinc-700 flex items-center justify-center text-xs shrink-0">
          {initials(title)}
        </div>
        <div className="min-w-0">
          <div className="font-medium truncate">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground truncate">{subtitle}</div>}
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto p-4 space-y-2 bg-[#0a0a0a]"
      >
        {isLoading && <div className="text-muted-foreground text-sm">Loading…</div>}

        {isError && (
          <div className="text-sm text-red-400 bg-red-500/10 rounded-xl px-3 py-2">
            {(error as Error)?.message ?? "Couldn't load messages"}
          </div>
        )}

        {messages.map((m) => {
          const mine = currentUserId ? m.senderId === currentUserId : false;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[70%] px-3 py-1.5 rounded-2xl ${
                  mine ? "bg-blue-600 rounded-br-md" : "bg-[#1f1f1f] rounded-bl-md"
                }`}
              >
                {!mine && (
                  <div className="text-xs font-medium text-blue-300 mb-0.5">
                    {m.senderName || (m.senderUsername ? `@${m.senderUsername}` : "Unknown")}
                  </div>
                )}
                <div className="whitespace-pre-wrap break-words">{m.content}</div>
                <div
                  className={`text-[10px] mt-0.5 text-right ${
                    mine ? "text-blue-200/70" : "text-muted-foreground"
                  }`}
                >
                  {formatWhen(m.createdAt)}
                  {m.editedAt ? " · edited" : ""}
                </div>
              </div>
            </div>
          );
        })}

        {!isLoading && !isError && messages.length === 0 && (
          <div className="text-center text-muted-foreground mt-10">
            No messages yet — say hello
          </div>
        )}
      </div>

      {sendMessage.isError && (
        <div className="px-4 pb-1 text-xs text-red-400">
          {(sendMessage.error as Error)?.message ?? "Couldn't send message"}
        </div>
      )}

      <div className="p-3 border-t border-white/10 shrink-0">
        <div className="flex gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Message..."
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label="Message"
            className="flex-1 bg-[#1f1f1f] border border-white/10 rounded-3xl px-4 py-2"
          />
          <button
            onClick={submit}
            disabled={sendMessage.isPending || !draft.trim()}
            className="px-5 bg-blue-600 rounded-2xl disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sendMessage.isPending ? "…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
