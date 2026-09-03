"use client";
import React from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, initials } from "@/lib/chat-format";

/**
 * Conversation list.
 *
 * Titles come from chatTitle(), which resolves a direct chat to its counterpart.
 * Previously this rendered `c.name || "Direct chat"`, and because chats.name is
 * null for DMs every conversation showed the same placeholder.
 */
export function ChatList({
  chats,
  activeId,
  onSelect,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  if (chats.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">No conversations yet</div>;
  }

  return (
    <div>
      {chats.map((c) => {
        const title = chatTitle(c);
        return (
          <button
            key={c.id}
            onClick={() => onSelect(c.id)}
            className={`w-full text-left px-4 py-3 hover:bg-white/5 border-l-2 ${
              activeId === c.id ? "border-blue-500 bg-white/5" : "border-transparent"
            }`}
          >
            <div className="flex items-center gap-3">
              <div className="relative shrink-0">
                <div className="w-9 h-9 rounded-full bg-zinc-700 flex items-center justify-center text-xs font-medium">
                  {initials(title)}
                </div>
                {c.peer?.isOnline && (
                  <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-green-500 border-2 border-[#0f0f0f]" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="font-medium truncate flex items-center gap-1">
                  {c.isPinned && <span className="text-[10px]">📌</span>}
                  {title}
                </div>
                <div className="text-xs text-muted-foreground truncate">
                  {c.peer ? `@${c.peer.username}` : c.type}
                </div>
              </div>

              <div className="text-[11px] text-muted-foreground shrink-0">
                {formatWhen(c.lastMessageAt ?? c.createdAt)}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
