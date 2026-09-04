"use client";
import React, { useMemo, useState } from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, userLabel } from "@/lib/chat-format";
import { useMe } from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
import { ChatList } from "@/components/chat/ChatList";
import { IconButton } from "@/components/ui/IconButton";

/**
 * The conversation column: a header with the main menu and a "new chat" pencil,
 * a search field that filters chats (by name, @username *and* message text),
 * the list itself, and a footer showing your own profile.
 */
export function ChatListSidebar({
  chats,
  activeId,
  currentUserId,
  onSelect,
  onOpen,
  onNewChat,
  onMenu,
  onMyProfile,
  onTogglePin,
  onToggleMute,
  loading,
}: {
  chats: ChatSummary[];
  activeId?: string;
  currentUserId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  onNewChat: () => void;
  onMenu: () => void;
  onMyProfile: () => void;
  onTogglePin?: (chat: ChatSummary) => void;
  onToggleMute?: (chat: ChatSummary) => void;
  loading?: boolean;
}) {
  const { data: me } = useMe();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((c) => {
      const title = chatTitle(c).toLowerCase();
      const uname = c.peer?.username.toLowerCase() ?? "";
      const last = (c.lastMessage?.content ?? "").toLowerCase();
      return title.includes(q) || uname.includes(q) || last.includes(q);
    });
  }, [chats, query]);

  const meName = me ? userLabel(me) : "";

  return (
    <div className="sidebar">
      {/* Header */}
      <div className="sidebar-head">
        <IconButton label="Main menu" onClick={onMenu}>
          <HamburgerIcon />
        </IconButton>

        <div className="sidebar-brand">
          <span className="sidebar-brand-mark">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M12 1.8 3.6 5.9v5.6c0 4.9 3.6 9 8.4 10.7 4.8-1.7 8.4-5.8 8.4-10.7V5.9L12 1.8Z" />
            </svg>
          </span>
          <span className="sidebar-brand-name">MatChat</span>
        </div>

        <div className="ml-auto">
          <IconButton label="New chat" onClick={onNewChat}>
            <SquarePenIcon />
          </IconButton>
        </div>
      </div>

      {/* Search */}
      <div className="sidebar-search">
        <label className="sidebar-search-field">
          <SearchIcon className="h-[17px] w-[17px] shrink-0 text-fog" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats and messages"
            className="sidebar-search-input"
            aria-label="Search conversations"
            autoComplete="off"
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="emoji-picker-clear"
            >
              <XIcon />
            </button>
          )}
        </label>
      </div>

      {/* List */}
      <div className="sidebar-scroll">
        {loading && chats.length === 0 ? (
          <div className="chatlist-skeleton" aria-hidden>
            {[68, 52, 76, 44, 60].map((w, i) => (
              <div key={i} className="chatlist-skeleton-row">
                <span className="skeleton-block skeleton-circle" />
                <span className="flex-1 space-y-2">
                  <span className="skeleton-block block h-3" style={{ width: "38%" }} />
                  <span className="skeleton-block block h-2.5" style={{ width: `${w}%` }} />
                </span>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 && query ? (
          <div className="chatlist-empty">
            <p className="chatlist-empty-title">No results</p>
            <p className="chatlist-empty-hint">Nothing matches “{query.trim()}”.</p>
          </div>
        ) : (
          <ChatList
            chats={filtered}
            activeId={activeId}
            currentUserId={currentUserId}
            onSelect={onSelect}
            onOpen={onOpen}
            onTogglePin={onTogglePin}
            onToggleMute={onToggleMute}
          />
        )}
      </div>

      {/* Footer: my profile */}
      <button onClick={onMyProfile} className="sidebar-me">
        <Avatar label={meName || "me"} src={me?.image} size={38} online={!!me?.isOnline} />
        <span className="min-w-0 flex-1">
          <span className="sidebar-me-name">{meName || "My profile"}</span>
          <span className="sidebar-me-sub">
            {me ? me.bio || `@${me.username}` : "tap to view your profile"}
          </span>
        </span>
        <SettingsIcon className="mr-0.5 h-[17px] w-[17px] shrink-0 text-fog" />
      </button>
    </div>
  );
}

/** Re-exported for the search field used elsewhere. */
export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function SettingsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function HamburgerIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h11" />
    </svg>
  );
}

function SquarePenIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
