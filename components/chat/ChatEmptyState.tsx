"use client";
import { useT as useUiText } from "@/lib/i18n";
import React from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { BookmarkIcon } from "@/components/chat/icons";

/**
 * The full-height placeholder shown before a chat has any visible messages.
 *
 * Extracted from ChatWindow so that file stays under its line-count guard while
 * the empty state keeps its per-kind presentation: a saved chat reads as the
 * user's own space, a channel counts subscribers, a group counts members, and
 * a DM shows the counterpart's @username and bio.
 */
export function ChatEmptyState({ chat }: { chat: ChatSummary | null }) {
  const localizedUi = useUiText();
  const title = chat ? chatTitle(chat) : "Chat";
  const saved = chat?.type === "saved";

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center px-6">
      {/* Avatar / icon with glow effect */}
      <div className="fade-up relative">
        <div className="rounded-full bg-gradient-to-br from-accent/15 to-accent/5 p-3">
          {saved ? (
            <span className="flex h-[80px] w-[80px] items-center justify-center rounded-full bg-gradient-to-br from-accent/20 to-accent/10 text-accent">
              <BookmarkIcon />
            </span>
          ) : (
            <Avatar label={title} src={chat?.peer?.image} size={104} online={chat?.peer?.isOnline} />
          )}
        </div>
        {/* Soft glow behind avatar */}
        <div className="absolute inset-4 -z-10 rounded-full bg-accent/8 blur-2xl" />
      </div>

      {/* Title and info */}
      <div className="fade-up" style={{ animationDelay: "60ms" }}>
        <div className="text-[22px] font-bold tracking-tight text-ink">{title}</div>
        {saved ? (
          <p className="mt-1 text-sm text-mist">your personal space</p>
        ) : chat?.type === "channel" ? (
          <p className="mt-1 text-sm text-mist">
            {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? "subscriber" : "subscribers"}
          </p>
        ) : chat?.type === "group" ? (
          <p className="mt-1 text-sm text-mist">
            {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? localizedUi("member") : localizedUi("members")}
          </p>
        ) : (
          <>
            {chat?.peer?.username && <p className="mt-0.5 text-sm text-accent">@{chat.peer.username}</p>}
            {chat?.peer?.bio && (
              <p className="mx-auto mt-2 max-w-sm whitespace-pre-wrap text-sm leading-relaxed text-mist">
                {chat.peer.bio}
              </p>
            )}
          </>
        )}
      </div>

      {/* Contextual hint */}
      <span
        className="fade-up mt-2 inline-flex items-center gap-2 rounded-full border border-line bg-panel/80 px-5 py-2 text-[13px] text-fog backdrop-blur-sm"
        style={{ animationDelay: "120ms" }}
      >
        <ChatBubbleSmallIcon />
        {saved
          ? localizedUi("Save notes, links and media here — they stay with you")
          : chat?.type === "channel"
            ? localizedUi("No posts yet")
            : chat?.type === "group"
              ? localizedUi("No messages yet — this is where the conversation starts")
              : localizedUi("No messages here yet — say hello 👋")}
      </span>
    </div>
  );
}

function ChatBubbleSmallIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-accent opacity-70">
      <path d="M21 11.5a8.38 8.38 0 0 1-9 8.4 9 9 0 0 1-3.6-.7L3 21l1.8-5.1a8.5 8.5 0 0 1-.8-3.7 8.38 8.38 0 0 1 8.4-9 8.38 8.38 0 0 1 8.6 8.3Z" />
    </svg>
  );
}
