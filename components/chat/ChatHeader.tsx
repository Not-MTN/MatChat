"use client";
import { memo, useRef } from "react";
import { captureHeroFrom, useHeroFlight, type HeroFrom } from "@/components/motion/hero";
import type { ChatSummary } from "@/lib/chat-format";
import { lastSeenText } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { IconButton } from "@/components/ui/IconButton";
import { PaletteBoardIcon } from "@/components/ui/AppIcons";
import { ArrowBack, BookmarkIcon, MoreVert, Phone, Video } from "./icons";
import { ChatToolsMenu, chatHasTools } from "./ChatToolsMenu";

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
  onOpenProfile?: (heroFrom?: HeroFrom | null) => void;
  onNotAvailable: (what: string) => void;
  /** Open the in-chat search panel under this header. */
  onSearchInChat?: () => void;
  /** True while that panel is open, so the button reads as active. */
  searching?: boolean;
  focusMode?: boolean;
  onToggleFocus?: () => void;
  /** The tapped row's avatar rect — this header avatar grows out of it (7.3). */
  heroFrom?: HeroFrom | null;
};

function ChatHeaderView({
  chat,
  title,
  subtitle,
  onBack,
  onOpenProfile,
  onSearchInChat,
  searching,
  focusMode,
  onToggleFocus,
  heroFrom = null,
}: ChatHeaderProps) {
  // The row → conversation transition lands here, on the header avatar.
  const headerAvatarRef = useRef<HTMLSpanElement>(null);
  useHeroFlight(headerAvatarRef, heroFrom);
  /*
   * The header no longer publishes `--mc-topbar-h` itself. The mini player has
   * to dock beneath everything that sits above the messages — topics, pinned
   * strip, search — not just beneath this bar, so ChatWindow measures the top
   * of the thread instead (see components/use-topbar-height.ts).
   */
  const hasTools = chatHasTools(chat);

  return (
    <header
      className="z-10 flex h-14 shrink-0 items-center gap-0.5 border-b border-line bg-panel/75 px-1.5 backdrop-blur-sm sm:h-16 sm:gap-1 sm:px-2"
    >
      {onBack && (
        <IconButton label="Back to chats" onClick={onBack} className="md:hidden">
          <ArrowBack />
        </IconButton>
      )}

      <button
        onClick={(e) => onOpenProfile?.(captureHeroFrom(headerAvatarRef.current ?? e.currentTarget))}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-1 text-start transition-colors hover:bg-hover sm:gap-3 sm:px-1.5"
      >
        {chat?.type === "saved" ? (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent sm:h-[42px] sm:w-[42px]">
            <BookmarkIcon />
          </span>
        ) : (
          <span ref={headerAvatarRef} className="shrink-0">
            <Avatar label={title} src={chat?.peer?.image} size={38} online={chat?.peer?.isOnline} />
          </span>
        )}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate text-[15px] font-semibold leading-tight text-ink sm:text-[16px]">
              {title}
            </span>
            <OfficialMark id={chat?.peer?.id} size={13} />
          </span>
          <span
            className={`block truncate text-[12px] leading-tight sm:text-[13px] ${
              subtitle?.online ? "text-online" : "text-mist"
            }`}
          >
            {subtitle?.text ?? "\u00a0"}
          </span>
        </span>
      </button>

      {/* 1:1 Private Voice & Video Calls in direct chats */}
      {chat?.type === "direct" && (
        <>
          <IconButton
            label="Voice call"
            onClick={() => {
              window.dispatchEvent(
                new window.CustomEvent("matchat:start-call", {
                  detail: {
                    chatId: chat.id,
                    peerId: chat.peer?.id ?? null,
                    withVideo: false,
                  },
                })
              );
            }}
          >
            <Phone />
          </IconButton>
          <IconButton
            label="Video call"
            onClick={() => {
              window.dispatchEvent(
                new window.CustomEvent("matchat:start-call", {
                  detail: {
                    chatId: chat.id,
                    peerId: chat.peer?.id ?? null,
                    withVideo: true,
                  },
                })
              );
            }}
          >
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
                new window.CustomEvent("matchat:toggle-voice-lounge", {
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
                new window.CustomEvent("matchat:toggle-group-sidebar", {
                  detail: { chatId: chat.id },
                })
              );
            }}
          >
            <UsersSidebarGlyph />
          </IconButton>
        </>
      )}
      {/*
        Checklists, whiteboard, games, events, moderation: one menu, where two
        rows of pills used to be. On phones it also carries the theme entry, so
        the palette button below can step aside and leave the title its room.
      */}
      {hasTools && <ChatToolsMenu chat={chat} />}
      {chat && chat.type !== "secret" && (
        <IconButton
          label="Chat theme"
          className={hasTools ? "max-sm:hidden" : undefined}
          onClick={() => {
            window.dispatchEvent(
              new window.CustomEvent("matchat:open-chat-theme", {
                detail: { chatId: chat.id },
              })
            );
          }}
        >
          <PaletteBoardIcon size={18} />
        </IconButton>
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
      {onToggleFocus && (
        <button
          type="button"
          aria-label={focusMode ? "Exit focus mode" : "Enter focus mode"}
          title={focusMode ? "Exit focus mode" : "Enter focus mode"}
          aria-pressed={!!focusMode}
          onClick={onToggleFocus}
          className={`hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl text-mist hover:bg-hover-2 hover:text-ink md:flex ${focusMode ? "bg-accent/15 text-accent" : ""}`}
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg>
        </button>
      )}
      <IconButton label="Chat info" onClick={() => onOpenProfile?.()}>
        <MoreVert />
      </IconButton>
    </header>
  );
}

export const ChatHeader = memo(ChatHeaderView, (a, b) =>
  a.chat === b.chat &&
  a.title === b.title &&
  a.subtitle?.text === b.subtitle?.text &&
  a.subtitle?.online === b.subtitle?.online &&
  a.onBack === b.onBack &&
  a.onOpenProfile === b.onOpenProfile &&
  // Reference identity is the right test: a new tap captures a new rect.
  a.heroFrom === b.heroFrom &&
  a.onNotAvailable === b.onNotAvailable &&
  a.onSearchInChat === b.onSearchInChat &&
  a.searching === b.searching &&
  a.focusMode === b.focusMode &&
  a.onToggleFocus === b.onToggleFocus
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
