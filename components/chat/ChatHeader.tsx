"use client";
import { memo } from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { lastSeenText } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { IconButton } from "@/components/ui/IconButton";
import { ArrowBack, BookmarkIcon, MoreVert, Phone, Video } from "./icons";
import { useTopbarHeight } from "@/components/use-topbar-height";

/**
 * The chat header: back button, title with avatar, presence/member subtitle,
 * the 1:1 call affordances and the info button.
 *
 * Extracted from ChatWindow as a pure view of the chat summary plus a few
 * callbacks, for the same reason every other strip was: a 2,000-line component
 * hides the fact that a feature has a view at all. The subtitle logic lived
 * inline in ChatWindow; it comes with the header because that is the only place
 * it is shown.
 */

/** Best subtitle for the chat header: presence, a last-seen line, or member/subscriber counts. */
export function headerSubtitle(chat: ChatSummary | null): { text: string; online: boolean } | null {
  if (chat?.type === "saved") {
    return { text: "your personal space", online: false };
  }
  if (chat?.type === "channel") {
    const n = chat.memberCount ?? 0;
    return { text: `${n} ${n === 1 ? "subscriber" : "subscribers"}`, online: false };
  }
  if (chat?.type === "group") {
    const n = chat.memberCount ?? 0;
    return { text: `${n} ${n === 1 ? "member" : "members"}`, online: false };
  }
  if (!chat?.peer) return null;
  const p = chat.peer;
  if (p.isOnline) return { text: "online", online: true };
  if (p.lastSeen) {
    const ls = lastSeenText(p.lastSeen);
    if (ls) return { text: ls, online: false };
  }
  return { text: `@${p.username}`, online: false };
}

type ChatHeaderProps = {
  chat: ChatSummary | null;
  title: string;
  subtitle: { text: string; online: boolean } | null;
  onBack?: () => void;
  onOpenProfile?: () => void;
  onNotAvailable: (what: string) => void;
  /** Open the in-chat search panel under this header. */
  onSearchInChat?: () => void;
  /** True while that panel is open, so the button reads as active. */
  searching?: boolean;
};

function ChatHeaderView({
  chat,
  title,
  subtitle,
  onBack,
  onOpenProfile,
  onNotAvailable,
  onSearchInChat,
  searching,
}: ChatHeaderProps) {
  // The mini player docks under this bar and lives outside the chat, so it
  // reads the height from here rather than guessing at it.
  const headerRef = useTopbarHeight();

  return (
    <header
      ref={headerRef}
      className="z-10 flex h-16 shrink-0 items-center gap-1 border-b border-line bg-panel/70 px-2 backdrop-blur-2xl"
    >
      {onBack && (
        <IconButton label="Back to chats" onClick={onBack} className="md:hidden">
          <ArrowBack />
        </IconButton>
      )}

      <button
        onClick={onOpenProfile}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-start transition-colors hover:bg-hover"
      >
        {chat?.type === "saved" ? (
          <span className="flex h-[42px] w-[42px] items-center justify-center rounded-full bg-accent/15 text-accent">
            <BookmarkIcon />
          </span>
        ) : (
          <Avatar label={title} src={chat?.peer?.image} size={42} online={chat?.peer?.isOnline} />
        )}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate text-[16px] font-semibold leading-tight text-ink">{title}</span>
            {/* Same set the profile sheet and the message rows read, so an open
                conversation, its log and the person's profile always agree. */}
            <OfficialMark id={chat?.peer?.id} size={13} />
          </span>
          <span
            className={`block truncate text-[13px] leading-tight ${
              subtitle?.online ? "text-online" : "text-mist"
            }`}
          >
            {subtitle?.text ?? "\u00a0"}
          </span>
        </span>
      </button>

      {/*
        Only offered in direct chats: a 1:1 call has no meaning in a group or
        a broadcast channel, and showing a dead control there is worse than
        showing none.
      */}
      {chat?.type === "direct" && (
        <>
          <IconButton label="Voice call (unavailable)" onClick={() => onNotAvailable("Voice calls")}>
            <Phone />
          </IconButton>
          <IconButton label="Video call (unavailable)" onClick={() => onNotAvailable("Video calls")}>
            <Video />
          </IconButton>
        </>
      )}
      {chat?.type === "group" && (
        <>
          <IconButton
            label="Voice lounge"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent("matchat:toggle-voice-lounge", {
                  detail: { chatId: chat.id },
                })
              );
            }}
          >
            <VoiceWaveGlyph />
          </IconButton>
          <IconButton
            label="Member list"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent("matchat:toggle-group-sidebar", {
                  detail: { chatId: chat.id },
                })
              );
            }}
          >
            <UsersSidebarGlyph />
          </IconButton>
        </>
      )}
      {onSearchInChat && (
        <IconButton
          label="Search in this chat"
          onClick={onSearchInChat}
          className={searching ? "bg-accent/15 text-accent" : undefined}
        >
          <SearchGlyph />
        </IconButton>
      )}
      <IconButton label="Chat info" onClick={onOpenProfile}>
        <MoreVert />
      </IconButton>
    </header>
  );
}

/**
 * Memoised on what the bar shows rather than on the subtitle object's identity.
 * ChatWindow re-renders on every keystroke in the composer and builds a fresh
 * subtitle object each time; comparing its text and flag instead keeps a
 * "last seen 5 minutes ago" line ticking (it is recomputed by the parent on
 * every render) while sparing the header — avatar, title, five icon buttons —
 * a rebuild per character typed.
 */
export const ChatHeader = memo(ChatHeaderView, (a, b) =>
  a.chat === b.chat &&
  a.title === b.title &&
  a.subtitle?.text === b.subtitle?.text &&
  a.subtitle?.online === b.subtitle?.online &&
  a.onBack === b.onBack &&
  a.onOpenProfile === b.onOpenProfile &&
  a.onNotAvailable === b.onNotAvailable &&
  a.onSearchInChat === b.onSearchInChat &&
  a.searching === b.searching
);

function SearchGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function VoiceWaveGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v18M8 7v10M16 7v10M4 11v2M20 11v2" />
    </svg>
  );
}

function UsersSidebarGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

