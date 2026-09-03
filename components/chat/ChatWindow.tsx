"use client";
import React, { useEffect, useRef, useState } from "react";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { chatTitle, formatWhen, initials } from "@/lib/chat-format";

/**
 * Message thread for one chat.
 *
 * Loading state is derived from which chat the current messages belong to rather
 * than a boolean set synchronously inside the effect — React 19's
 * react-hooks/set-state-in-effect rule rejects the latter, and deriving it also
 * avoids a flash of "No messages yet" while a new thread loads.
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
  const [loaded, setLoaded] = useState<{ chatId: string; messages: MessageRow[] } | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const isStale = loaded?.chatId !== chatId;
  const messages = isStale ? [] : loaded!.messages;

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}`);
        if (cancelled) return;
        if (!res.ok) {
          setError(res.status === 403 ? "You don't have access to this chat" : "Couldn't load messages");
          return;
        }
        const data: MessageRow[] = await res.json();
        if (!cancelled) {
          setLoaded({ chatId, messages: data });
          setError(null);
        }
      } catch {
        if (!cancelled) setError("Couldn't load messages");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [chatId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const send = async () => {
    const content = input.trim();
    if (!content || sending) return;

    setSending(true);
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId, content }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(body?.error ?? "Couldn't send message");
        return;
      }
      const message: MessageRow = await res.json();
      setLoaded((prev) =>
        prev && prev.chatId === chatId
          ? { chatId, messages: [...prev.messages, message] }
          : { chatId, messages: [message] }
      );
      setInput("");
      setError(null);
    } catch {
      setError("Couldn't send message");
    } finally {
      setSending(false);
    }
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

      <div className="flex-1 overflow-auto p-4 space-y-2 bg-[#0a0a0a]">
        {isStale && <div className="text-muted-foreground text-sm">Loading…</div>}

        {error && (
          <div className="text-sm text-red-400 bg-red-500/10 rounded-xl px-3 py-2">{error}</div>
        )}

        {!isStale &&
          messages.map((m) => {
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

        {!isStale && messages.length === 0 && !error && (
          <div className="text-center text-muted-foreground mt-10">
            No messages yet — say hello
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="p-3 border-t border-white/10 shrink-0">
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="Message..."
            maxLength={4000}
            className="flex-1 bg-[#1f1f1f] border border-white/10 rounded-3xl px-4 py-2"
          />
          <button
            onClick={send}
            disabled={sending || !input.trim()}
            className="px-5 bg-blue-600 rounded-2xl disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sending ? "…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
