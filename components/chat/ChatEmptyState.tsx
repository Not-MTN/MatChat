"use client";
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
  const title = chat ? chatTitle(chat) : "Chat";
  const saved = chat?.type === "saved";

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <div className="rounded-full bg-accent/10 p-2">
        {saved ? (
          <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-accent/15 text-accent">
            <BookmarkIcon />
          </span>
        ) : (
          <Avatar label={title} src={chat?.peer?.image} size={104} online={chat?.peer?.isOnline} />
        )}
      </div>
      <div>
        <div className="text-[22px] font-bold text-ink">{title}</div>
        {saved ? (
          <p className="mt-0.5 text-sm text-mist">your personal space</p>
        ) : chat?.type === "channel" ? (
          <p className="mt-0.5 text-sm text-mist">
            {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? "subscriber" : "subscribers"}
          </p>
        ) : chat?.type === "group" ? (
          <p className="mt-0.5 text-sm text-mist">
            {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? "member" : "members"}
          </p>
        ) : (
          <>
            {chat?.peer?.username && <p className="text-sm text-accent">@{chat.peer.username}</p>}
            {chat?.peer?.bio && (
              <p className="mx-auto mt-2 max-w-sm whitespace-pre-wrap text-sm leading-relaxed text-mist">
                {chat.peer.bio}
              </p>
            )}
          </>
        )}
      </div>
      {/*
        The closing line is the one place this component can lie. "Say hello" is
        true in a direct chat, and in a group it is at best a guess: a group can
        be set to admins-only, and a channel is broadcast by definition, so the
        invite would be aimed at people who cannot take it. Those two kinds say
        what is true from the outside — there is nothing here yet — and leave the
        composer to say the rest.
      */}
      <span className="mt-1 rounded-full border border-line bg-panel px-4 py-1.5 text-sm text-fog">
        {saved
          ? "Save notes, links and media here — they stay with you"
          : chat?.type === "channel"
            ? "No posts yet"
            : chat?.type === "group"
              ? "No messages yet — this is where the conversation starts"
              : "No messages here yet — say hello 👋"}
      </span>
    </div>
  );
}
