"use client";
import React, { useMemo, useState } from "react";
import type { ChatSummary, ContactSummary } from "@/lib/chat-format";
import { chatTitle, presenceLabel, userLabel } from "@/lib/chat-format";
import { useContacts, useCreateChat, useMe } from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
import { ChatList } from "@/components/chat/ChatList";
import { IconButton } from "@/components/ui/IconButton";

/**
 * The full conversation column. Telegram-style: a header with the main-menu
 * button and a "new chat" pencil, a search field that filters your chats, the
 * chat list itself, and a footer showing your own profile.
 *
 * A Chats / Contacts toggle lets you switch the column to your saved contacts
 * (your address book) without opening the full Contacts modal.
 */
export function ChatListSidebar({
  chats,
  activeId,
  onSelect,
  onOpen,
  onNewChat,
  onMenu,
  onMyProfile,
  loading,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  onNewChat: () => void;
  onMenu: () => void;
  onMyProfile: () => void;
  loading?: boolean;
}) {
  const { data: me } = useMe();
  const { data: contacts } = useContacts();
  const createChat = useCreateChat();
  const [tab, setTab] = useState<"chats" | "contacts">("chats");
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState<"inbox" | "archive" | string>("inbox");

  const q = query.trim().toLowerCase();

  const folders = useMemo(() => {
    const names = new Set<string>();
    for (const c of chats) if (c.folder) names.add(c.folder);
    return Array.from(names).sort();
  }, [chats]);

  const archivedCount = chats.filter((c) => c.isArchived).length;

  const filtered = useMemo(() => {
    let list = chats;
    if (folder === "archive") list = list.filter((c) => c.isArchived);
    else if (folder === "inbox") list = list.filter((c) => !c.isArchived);
    else list = list.filter((c) => c.folder === folder);
    if (!q) return list;
    return list.filter((c) => {
      const title = chatTitle(c).toLowerCase();
      const uname = c.peer?.username.toLowerCase() ?? "";
      return title.includes(q) || uname.includes(q);
    });
  }, [chats, q, folder]);

  const contactList = useMemo(() => {
    const list = contacts ?? [];
    if (!q) return list;
    return list.filter((c) => {
      const label = (c.nickname || userLabel(c)).toLowerCase();
      return label.includes(q) || c.username.toLowerCase().includes(q);
    });
  }, [contacts, q]);

  const contactCount = contacts?.length ?? 0;

  const openChat = (id: string) => {
    // Return to the Chats list so the thread you just opened is highlighted.
    setTab("chats");
    setQuery("");
    onSelect(id);
  };

  const startChat = (contact: ContactSummary) => {
    // If a DM already exists, jump straight to it instead of an extra API call.
    if (contact.chatId) {
      openChat(contact.chatId);
      return;
    }
    if (createChat.isPending) return;
    createChat.mutate(contact.userId, {
      onSuccess: (chat) => openChat(chat.id),
    });
  };

  const meName = me ? userLabel(me) : "";
  const meOnline = !!me?.isOnline;

  return (
    <div className="flex h-full w-full flex-col bg-panel">
      {/* Header: main menu + new chat */}
      <div className="flex items-center gap-0.5 px-1.5 pt-1.5">
        <IconButton label="Main menu" onClick={onMenu}>
          <Hamburger />
        </IconButton>
        <IconButton label="New chat" onClick={onNewChat}>
          <SquarePen />
        </IconButton>
        <span className="ml-auto px-2 text-[13px] font-semibold tracking-tight text-mist">
          MatChat
        </span>
      </div>

      {/* Chats / Contacts toggle */}
      <div className="flex items-center gap-1 px-3 pb-2 pt-1">
        <TabButton active={tab === "chats"} onClick={() => setTab("chats")}>
          Chats
        </TabButton>
        <TabButton active={tab === "contacts"} onClick={() => setTab("contacts")}>
          Contacts{contactCount > 0 ? ` (${contactCount})` : ""}
        </TabButton>
      </div>
      {tab === "chats" && (
        <div className="flex flex-wrap gap-1 px-3 pb-2">
          <TabButton active={folder === "inbox"} onClick={() => setFolder("inbox")}>
            Inbox
          </TabButton>
          <TabButton active={folder === "archive"} onClick={() => setFolder("archive")}>
            Archive{archivedCount ? ` (${archivedCount})` : ""}
          </TabButton>
          {folders.map((f) => (
            <TabButton key={f} active={folder === f} onClick={() => setFolder(f)}>
              {f}
            </TabButton>
          ))}
        </div>
      )}

      {/* Search */}
      <div className="px-3 pb-2 pt-0">
        <label className="flex items-center gap-2.5 rounded-2xl bg-panel-2 px-3.5 py-2.5 transition focus-within:ring-2 focus-within:ring-accent/60">
          <SearchIcon className="h-[18px] w-[18px] shrink-0 text-fog" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === "contacts" ? "Search contacts" : "Search"}
            className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog"
            aria-label={tab === "contacts" ? "Search contacts" : "Search conversations"}
          />
          {query && (
            <button onClick={() => setQuery("")} aria-label="Clear search" className="text-fog hover:text-ink">
              <X />
            </button>
          )}
        </label>
      </div>

      {/* List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {tab === "contacts" ? (
          !contacts ? (
            <div className="px-4 py-10 text-center text-sm text-fog">Loading contacts…</div>
          ) : contactList.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-fog">
              {q ? `No contacts match “${query}”.` : "No saved contacts yet. Add some from the menu → Contacts."}
            </div>
          ) : (
            <ul>
              {contactList.map((c) => {
                const presence = presenceLabel({ isOnline: c.isOnline, lastSeen: c.lastSeen });
                const title = c.nickname || userLabel(c);
                return (
                  <li key={c.userId}>
                    <button
                      onClick={() => startChat(c)}
                      disabled={createChat.isPending}
                      className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-white/[0.04] active:bg-white/[0.05] disabled:opacity-60"
                    >
                      <Avatar label={title} src={c.image} size={46} online={c.isOnline} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-ink">{title}</span>
                        <span className="block truncate text-xs text-mist">
                          @{c.username} ·{" "}
                          <span className={presence.online ? "text-online" : ""}>{presence.text}</span>
                        </span>
                        {c.note ? <span className="block truncate text-xs italic text-fog">“{c.note}”</span> : null}
                      </span>
                      <span className="rounded-full bg-accent/15 p-1.5 text-accent">
                        <SendGlyph />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : loading && chats.length === 0 ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-xl p-2">
                <div className="h-[52px] w-[52px] animate-pulse rounded-full bg-elev" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-1/3 animate-pulse rounded-full bg-elev" />
                  <div className="h-3 w-2/3 animate-pulse rounded-full bg-elev/70" />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 && query ? (
          <div className="px-4 py-10 text-center text-sm text-fog">No chats match “{query}”.</div>
        ) : (
          <ChatList
            chats={filtered}
            activeId={activeId}
            onSelect={onSelect}
            onOpen={onOpen}
          />
        )}
      </div>

      {/* Footer: my profile */}
      <button
        onClick={onMyProfile}
        className="mx-2 mb-2 flex items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-white/[0.04] active:bg-white/[0.05]"
      >
        <Avatar label={meName || "me"} src={me?.image} size={42} online={meOnline} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-ink">
            {meName || "My profile"}
          </span>
          <span className="block truncate text-xs text-mist">
            {me ? (me.bio ? me.bio : `@${me.username}`) : "tap to view your profile"}
          </span>
        </span>
        <SettingsIcon className="mr-1 h-[18px] w-[18px] text-fog" />
      </button>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
        active ? "bg-accent text-white" : "text-mist hover:text-ink"
      }`}
    >
      {children}
    </button>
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

export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function Hamburger() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <path d="M3 6h18M3 12h18M3 18h12" />
    </svg>
  );
}

function SquarePen() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function SendGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  );
}

function X() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
