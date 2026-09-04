"use client";
import React from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, presenceLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";

/**
 * Conversation list — one polished row per chat, Telegram-style: a round avatar
 * with a presence dot, the contact's name, a secondary presence line and the
 * relative time on the right.
 */
export function ChatList({
  chats,
  activeId,
  onSelect,
  onOpen,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
}) {
  if (chats.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-panel-2 text-mist">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        </div>
        <p className="mt-1 text-sm font-medium text-ink">No conversations yet</p>
        <p className="text-sm text-fog">Tap the pencil above to message someone.</p>
      </div>
    );
  }

  return (
    <div className="pb-2">
      {chats.map((c) => {
        const title = chatTitle(c);
        const presence = c.peer ? presenceLabel(c.peer) : { text: "", online: false };
        const subtitle = c.peer
          ? presence.online
            ? "online"
            : presence.text
              ? presence.text
              : `@${c.peer.username}`
          : c.type === "group"
            ? groupSubtitle(c.memberCount)
            : c.type === "channel"
              ? channelSubtitle(c.memberCount)
              : "";
        const active = activeId === c.id;

        return (
          <button
            key={c.id}
            onClick={() => onSelect(c.id)}
            onDoubleClick={() => onOpen(c)}
            className={`group mx-1 flex w-[calc(100%-8px)] items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors ${
              active
                ? "bg-accent/[0.13] shadow-[inset_0_0_0_1px_rgba(47,155,255,0.22)]"
                : "hover:bg-white/[0.04] active:bg-white/[0.06]"
            }`}
            aria-pressed={active}
          >
            <span className="relative shrink-0 pl-1">
              <Avatar
                label={title}
                src={c.peer?.image}
                size={52}
                online={c.peer?.isOnline}
              />
              {c.isMuted && (
                <span className="absolute -right-1 top-7 flex h-4 w-4 items-center justify-center rounded-full bg-panel text-mist ring-2 ring-panel">
                  <BellIcon className="h-2.5 w-2.5" />
                </span>
              )}
            </span>

            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span
                  className={`truncate text-[15px] font-medium ${
                    active ? "text-ink" : "text-ink/90"
                  }`}
                >
                  {title}
                </span>
              </span>
              <span className="mt-0.5 flex items-center gap-1 text-[13px] text-mist">
                <span className="truncate">
                  {subtitle || (c.peer?.bio ? c.peer.bio : "\u00a0")}
                </span>
              </span>
            </span>

            <span className="flex shrink-0 flex-col items-end gap-1 pr-1">
              <span
                className={`text-[11px] font-medium ${
                  presence.online ? "text-accent" : "text-fog"
                }`}
              >
                {formatWhen(c.lastMessageAt ?? c.createdAt)}
              </span>
              {c.isPinned && (
                <svg width="12" height="12" viewBox="0 0 24 24" className="text-fog" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 17v5" />
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
                </svg>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function groupSubtitle(count: number | null): string {
  if (count == null || count <= 0) return "Group";
  return `${count} ${count === 1 ? "member" : "members"}`;
}

function channelSubtitle(count: number | null): string {
  if (count == null || count <= 0) return "Channel";
  return `${count} ${count === 1 ? "subscriber" : "subscribers"}`;
}

function BellIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}
