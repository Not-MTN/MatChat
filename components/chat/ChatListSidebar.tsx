"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { Trans, useT } from "@/lib/i18n";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import type { ChatSummary, ContactSummary } from "@/lib/chat-format";
import type { HeroFrom } from "@/components/motion/hero";
import { chatTitle, presenceLabel, userLabel } from "@/lib/chat-format";
import type { MessageSearchFilters } from "@/lib/chat-queries";
import {
  chatKeys,
  useContacts,
  useCreateChat,
  useEnsureSavedChat,
  useMe,
  useSearchMessages,
  useSecretSearchHits,
} from "@/lib/chat-queries";
import { MIN_SEARCH_QUERY, SAVED_CHAT_TYPE } from "@/lib/constants";
import { StoriesBar } from "@/components/stories/StoriesBar";
import { Avatar } from "@/components/ui/Avatar";
import { usePrefs } from "@/components/providers";
import { resolveChatFolders } from "@/lib/chat-folders";
import { FolderEditor } from "@/components/chat/FolderEditor";
import { EmptyState } from "@/components/ui/EmptyState";
import { DiscordUserBar } from "@/components/profile/DiscordUserBar";
import { ChatList } from "@/components/chat/ChatList";
import { useChatListKeys } from "@/components/use-list-keys";
import { MessageHitRow } from "@/components/chat/MessageHitRow";
import { IconButton } from "@/components/ui/IconButton";
import { BookmarkIcon } from "@/components/chat/icons";
import { ARCHIVE_ROW_HEIGHT, useArchiveReveal } from "@/components/chat/use-archive-reveal";

/**
 * The full conversation column. Telegram-style: a header with the main-menu
 * button and a "new chat" pencil, a search field that filters your chats, the
 * chat list itself, and a footer showing your own profile.
 *
 * A Chats / Contacts toggle lets you switch the column to your saved contacts
 * (your address book) without opening the full Contacts modal.
 */
/**
 * The height of the column's small pill controls (Chats/Contacts, folders, the
 * archive's back control).
 *
 * 36px, up from the 24px the chips were. 24 is exactly WCAG 2.2's floor for a
 * target and is not a size anyone wants to hit with a thumb: these were the
 * smallest controls in a column whose rows are 68px and whose header buttons are
 * 44px. This is exported — like ARCHIVE_ROW_HEIGHT — so the DOM carries the real
 * number and a test can read it instead of pattern-matching a utility class.
 */
export const CHIP_MIN_HEIGHT = 36;

export function ChatListSidebar({
  chats,
  activeId,
  onSelect,
  onOpen,
  onNewChat,
  onMenu,
  onMyProfile,
  onOpenSettings,
  onViewSelfProfile,
  loading,
  searchTerm,
  onSearchTermChange,
  onOpenHit,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string, heroFrom?: HeroFrom | null) => void;
  onOpen: (chat: ChatSummary) => void;
  onNewChat: () => void;
  onMenu: () => void;
  onMyProfile: () => void;
  onOpenSettings?: () => void;
  onViewSelfProfile?: (userId: string) => void;
  loading?: boolean;
  /**
   * Open a message-search result: switch to its chat AND land on the message.
   *
   * It used to just open the chat, which for a hit from six months ago meant
   * arriving at the newest message and scrolling — the one thing a search result
   * exists to save you. The shell owns the jump because the thread is rendered
   * over there, not here.
   */
  onOpenHit?: (chatId: string, messageId: string) => void;
  /**
   * Optional controlled search term. The sidebar keeps its own state when this
   * is omitted; the app shell passes it so tapping a #hashtag in a message can
   * drop the tag straight into this box.
   */
  searchTerm?: string;
  onSearchTermChange?: (term: string) => void;
}) {
  const localizedUi = useUiText();
  const t = useT();
  const queryClient = useQueryClient();
  const refreshingChats = useIsFetching({ queryKey: chatKeys.chats }) > 0;
  const refreshChats = useCallback(() => { void queryClient.invalidateQueries({ queryKey: chatKeys.chats }); }, [queryClient]);
  const { data: me } = useMe();
  const { prefs } = usePrefs();
  const [folderEditorOpen, setFolderEditorOpen] = useState(false);
  const { data: contacts } = useContacts();
  const createChat = useCreateChat();
  const ensureSaved = useEnsureSavedChat();
  const [tab, setTab] = useState<"chats" | "contacts">("chats");
  const [ownQuery, setOwnQuery] = useState("");
  const query = searchTerm ?? ownQuery;
  const setQuery = useCallback(
    (term: string) => {
      setOwnQuery(term);
      onSearchTermChange?.(term);
    },
    [onSearchTermChange]
  );
  const [folder, setFolder] = useState<"inbox" | "archive" | string>("inbox");
  const [smartFilter, setSmartFilter] = useState<"all" | "unread" | "dms" | "groups">("all");

  // Message-search filters: an attachment kind, a sender, and a date window.
  // Kept out of the main search box so the box still filters chats by name.
  const [searchHas, setSearchHas] = useState<MessageSearchFilters["has"] | undefined>(undefined);
  const [searchFrom, setSearchFrom] = useState("");
  const [searchAfter, setSearchAfter] = useState("");
  const [searchBefore, setSearchBefore] = useState("");
  const messageFilters: MessageSearchFilters = {
    from: searchFrom,
    has: searchHas,
    // A date-only picker is widened to its whole UTC day so "since 2026-01-05"
    // means every message from that day on, and "until" includes the whole day.
    after: searchAfter ? `${searchAfter}T00:00:00.000Z` : undefined,
    before: searchBefore ? `${searchBefore}T23:59:59.999Z` : undefined,
  };
  const hasMessageFilters = Boolean(
    searchFrom.trim() || searchHas || searchAfter || searchBefore
  );

  /*
   * The box stays fully responsive (its own state is the value in the input),
   * while the FILTER runs against a deferred copy: typing "paris" no longer
   * re-filters and re-renders every row on each of five keystrokes, because
   * React is allowed to drop an intermediate value when it is behind. This is
   * the cheapest large win in a list that is re-rendered by every poll tick.
   */
  const deferredQuery = React.useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  // Saved Messages: a dedicated, always-available row above the list, so the
  // chat itself is excluded from the regular list (it never has to compete for
  // ordering with pinned chats). Until the user has opened it once it does not
  // exist yet; `openSaved` creates it lazily on first tap.
  const savedChat = chats.find((c) => c.type === SAVED_CHAT_TYPE) ?? null;
  const openSaved = () => {
    if (savedChat) {
      openChat(savedChat.id);
      return;
    }
    if (ensureSaved.isPending) return;
    ensureSaved.mutate(undefined, {
      onSuccess: (res) => openChat(res.id),
    });
  };

  const folders = useMemo(() => resolveChatFolders(prefs.chatFolders, chats), [prefs.chatFolders, chats]);

  const archivedCount = useMemo(() => chats.reduce((n, c) => n + (c.isArchived ? 1 : 0), 0), [chats]);

  // Pull-down reveal for the archived row. Disabled while searching or in the
  // archive itself, so the gesture never fights those views.
  const listRef = useRef<HTMLDivElement | null>(null);
  const {
    height: archiveHeight,
    dragging: archiveDragging,
    refreshReady,
    collapse: collapseArchive,
    expand: expandArchive,
    handlers: archiveHandlers,
  } = useArchiveReveal(tab === "chats" && folder !== "archive", listRef, refreshChats);
  const enterArchive = useCallback(() => {
    setFolder("archive");
    collapseArchive();
  }, [collapseArchive]);
  const leaveArchive = useCallback(() => {
    setFolder("inbox");
    collapseArchive();
  }, [collapseArchive]);

  const matchesQuery = useCallback(
    (c: ChatSummary) => {
      const title = chatTitle(c).toLowerCase();
      const uname = c.peer?.username.toLowerCase() ?? "";
      return title.includes(q) || uname.includes(q);
    },
    [q]
  );

  const unreadChatCount = useMemo(
    () =>
      chats.reduce(
        (n, c) =>
          n + (!c.isArchived && c.type !== SAVED_CHAT_TYPE && (c.unreadCount ?? 0) > 0 ? 1 : 0),
        0
      ),
    [chats]
  );

  const filtered = useMemo(() => {
    // Saved Messages is rendered as its own row above the list, never inside it.
    let list = chats.filter((c) => c.type !== SAVED_CHAT_TYPE);
    if (folder === "archive") list = list.filter((c) => c.isArchived);
    else if (folder === "inbox") list = list.filter((c) => !c.isArchived);
    else list = list.filter((c) => c.folder === folder);

    if (folder !== "archive") {
      if (smartFilter === "unread") {
        list = list.filter((c) => (c.unreadCount ?? 0) > 0);
      } else if (smartFilter === "dms") {
        list = list.filter((c) => c.type !== "group" && c.type !== "channel");
      } else if (smartFilter === "groups") {
        list = list.filter((c) => c.type === "group" || c.type === "channel");
      }
    }

    if (!q) return list;
    return list.filter(matchesQuery);
  }, [chats, q, folder, smartFilter, matchesQuery]);

  /**
   * Archived chats that match the search, shown as their own section.
   *
   * Searching used to filter `!isArchived` before matching, which made an
   * archived conversation impossible to find by name: you had to already know
   * it was archived, reveal the row, and search again. Archiving is a filing
   * decision, not a request to be forgotten — so matches surface here, kept in
   * a separate labelled group so the inbox results stay unambiguous.
   *
   * Only while searching, and never in the archive folder itself (there the
   * main list is already the archive).
   */
  const archivedHits = useMemo(() => {
    if (!q || folder === "archive") return [];
    return chats.filter((c) => c.isArchived && matchesQuery(c));
  }, [chats, q, folder, matchesQuery]);

  const contactList = useMemo(() => {
    const list = contacts ?? [];
    if (!q) return list;
    return list.filter((c) => {
      const label = (c.nickname || userLabel(c)).toLowerCase();
      return label.includes(q) || c.username.toLowerCase().includes(q);
    });
  }, [contacts, q]);

  // Message-content search runs on the server (the client only ever holds a
  // page of each thread), so it is a query rather than another local filter.
  // It is active for a real text term OR any of the filters, so a filter-only
  // search ("every photo", "anything from Ana last week") still works.
  const searchingMessages =
    tab === "chats" && (q.length >= MIN_SEARCH_QUERY || hasMessageFilters);
  const { data: messageHits, isFetching: hitsLoading } = useSearchMessages(
    searchingMessages ? query : "",
    searchingMessages ? messageFilters : {},
  );
  /**
   * Secret-chat hits come from this device, not the server: the server holds
   * ciphertext and cannot search it, so what a secret chat can find is what this
   * browser has already decrypted. They are merged into the same list rather
   * than shown separately, because to the person searching there is one search
   * box and it either finds the message or it does not.
   */
  const secretHits = useSecretSearchHits(searchingMessages ? query : "");
  const hits = useMemo(() => {
    const serverHits = searchingMessages && Array.isArray(messageHits) ? messageHits : [];
    if (secretHits.length === 0) return serverHits;
    const seen = new Set(serverHits.map((h) => h.id));
    const extra = secretHits
      .filter((h) => !seen.has(h.messageId))
      .map((h) => {
        const chat = chats.find((c) => c.id === h.chatId);
        return {
          id: h.messageId,
          chatId: h.chatId,
          chatName: chat?.name ?? null,
          chatType: chat?.type ?? "secret",
          peerUsername: chat?.peer?.username ?? null,
          peerDisplayName: chat?.peer?.displayName ?? chat?.peer?.name ?? null,
          peerImage: chat?.peer?.image ?? null,
          content: h.text,
          createdAt: h.createdAt,
          senderId: h.senderId,
          senderName: h.senderName,
          senderUsername: chat?.peer?.username ?? null,
          isMine: h.senderId === me?.id,
        };
      });
    return [...serverHits, ...extra];
  }, [searchingMessages, messageHits, secretHits, chats, me?.id]);

  const contactCount = contacts?.length ?? 0;

  /**
   * Pinned chats get their reorderable strip only on the full, unfiltered
   * inbox. The reorder request must contain the caller's COMPLETE pinned set,
   * which a search/archive/folder view never shows; a pinned-but-archived chat
   * is also invisible here, so the strip is disabled while one exists (pinned
   * archived chats keep their plain row behaviour in the archive view instead).
   */
  const showPinnedReorder =
    tab === "chats" &&
    folder === "inbox" &&
    !q &&
    chats.some((c) => c.isPinned) &&
    !chats.some((c) => c.isPinned && c.isArchived);

  const openChat = (id: string, heroFrom?: HeroFrom | null) => {
    // Return to the Chats list so the thread you just opened is highlighted.
    setTab("chats");
    setQuery("");
    onSelect(id, heroFrom);
  };

  /** Open a search result on the message itself, not just on its chat. */
  const openHit = (chatId: string, messageId: string) => {
    setTab("chats");
    setQuery("");
    if (onOpenHit) onOpenHit(chatId, messageId);
    else onSelect(chatId);
  };

  /*
   * j / k / Enter over the conversations actually on screen — the filtered,
   * archived, folded list, not the raw inbox. Disabled while the archive
   * reveal or the message search owns the pane, and while the list is showing
   * contacts: there, j/k has no selection to move.
   */
  useChatListKeys({
    chatIds: filtered.map((c) => c.id),
    activeId: activeId ?? null,
    onSelect: openChat,
    enabled: tab === "chats" && !searchingMessages,
  });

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

  return (
    <div className="flex h-full w-full flex-col bg-panel">
      {/* Header: main menu + new chat */}
      <div className="flex items-center gap-0.5 px-1.5 pt-1.5">
        <span data-coach="menu"><IconButton label={t("Main menu")} onClick={onMenu}>
          <Hamburger />
        </IconButton></span>
        <span data-coach="new-chat"><IconButton label={t("New chat")} onClick={onNewChat}>
          <SquarePen />
        </IconButton></span>
        <span className="ms-auto flex items-center gap-1.5 px-2 text-[14px] font-bold tracking-tight">
          <span className="bg-gradient-to-r from-accent to-wordmark-end bg-clip-text text-transparent">Mat</span>
          <span className="text-ink">Chat</span>
        </span>
      </div>

      {/* Chats / Contacts toggle */}
      <div className="flex items-center gap-1 px-3 pb-2 pt-1">
        <TabButton active={tab === "chats"} onClick={() => setTab("chats")}>
          {t("Chats")}
        </TabButton>
        <TabButton active={tab === "contacts"} onClick={() => setTab("contacts")}>
          {t("Contacts")}{contactCount > 0 ? ` (${contactCount})` : ""}
        </TabButton>
        {tab === "chats" && <button type="button" onClick={() => setFolderEditorOpen(true)} className="ms-auto min-h-11 rounded-lg px-2 text-xs font-semibold text-mist hover:bg-hover hover:text-ink" aria-label="Manage folders">{t("Manage folders")}</button>}
      </div>
      {/*
        Archive is no longer one of these chips: it is revealed by pulling the
        list down (see the archive row below). The chips remain for the inbox
        and the user's own folders.
      */}
      {tab === "chats" && folder !== "archive" && (folders.length > 0) && (
        <div className="flex flex-wrap gap-1 px-3 pb-2">
          <TabButton active={folder === "inbox"} onClick={() => setFolder("inbox")}>
            {t("Inbox")}
          </TabButton>
          {folders.map((f) => (
            <TabButton key={f.id} active={folder === f.name} onClick={() => setFolder(f.name)}>
              <span aria-hidden="true" className={`me-1 size-2 rounded-full ${folder === f.name ? "bg-white" : ({ blue: "bg-blue-400", violet: "bg-violet-400", green: "bg-emerald-400", orange: "bg-orange-400", rose: "bg-rose-400" }[f.color])}`} /><span aria-hidden="true" className="me-1">{f.icon}</span>{f.name}
            </TabButton>
          ))}
        </div>
      )}

      {tab === "chats" && folder === "archive" && (
        <div className="flex items-center gap-2 px-3 pb-2">
          <button
            onClick={leaveArchive}
            style={{ minHeight: CHIP_MIN_HEIGHT }}
            className="flex items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold text-mist transition-colors hover:text-ink"
          >
            <BackChevron />
            {t("Chats")}
          </button>
          <span className="text-[13px] font-semibold text-ink">
            {t("Archived")}{archivedCount ? ` (${archivedCount})` : ""}
          </span>
        </div>
      )}

      {/* Search */}
      <div data-coach="search" className="px-3 pb-2 pt-0">
        <label className="flex items-center gap-2.5 rounded-2xl bg-panel-2 px-3.5 py-2.5 transition-colors focus-within:bg-panel-2/80 focus-within:ring-2 focus-within:ring-accent/40 focus-within:shadow-sm">
          <SearchIcon className="h-[18px] w-[18px] shrink-0 text-fog transition-colors focus-within:text-accent" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="auto" placeholder={t(tab === "contacts" ? "Search contacts" : "Search")}
            className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog"
            aria-label={t(tab === "contacts" ? "Search contacts" : "Search conversations")}
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              aria-label={t("Clear search")}
              className="-my-1 shrink-0 rounded-full p-2 text-fog transition-colors hover:bg-hover-2 hover:text-ink"
            >
              <X />
            </button>
          )}
        </label>
      </div>

      {/* Message-search filters: only while the server-side message search is
          running, and always below the box so the box stays the first input. */}
      {searchingMessages && (
        <MessageSearchFiltersBar
          has={searchHas}
          onHas={setSearchHas}
          from={searchFrom}
          onFrom={setSearchFrom}
          after={searchAfter}
          onAfter={setSearchAfter}
          before={searchBefore}
          onBefore={setSearchBefore}
          onClear={() => {
            setSearchHas(undefined);
            setSearchFrom("");
            setSearchAfter("");
            setSearchBefore("");
          }}
        />
      )}

      {/* 24-Hour Ephemeral Stories Ring Bar (below Search input so Search remains first input) */}
      {tab === "chats" && folder !== "archive" && !q && me?.id && (
        <StoriesBar
          currentUserId={me.id}
          currentUserLabel={me.displayName || me.name || me.username}
          currentUserImage={me.image}
        />
      )}

      {/* Smart Chat Filter Pills (All / Unread / DMs / Groups) */}
      {tab === "chats" && folder !== "archive" && !searchingMessages && (
        <div
          className="flex items-center gap-1 overflow-x-auto px-3 pb-2"
          data-smart-chat-filters=""
        >
          {(
            [
              ["all", t("All")],
              [
                "unread",
                unreadChatCount > 0 ? `${t("Unread")} (${unreadChatCount})` : t("Unread"),
              ],
              ["dms", t("DMs")],
              ["groups", t("Groups")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSmartFilter(key)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                smartFilter === key
                  ? "bg-accent/15 text-accent ring-1 ring-accent/40"
                  : "bg-panel-2 text-mist hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* List */}
      <div
        ref={listRef}
        {...(tab === "chats" && folder !== "archive" ? archiveHandlers : {})}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-1 pb-2"
      >
        {(refreshReady || refreshingChats) && tab === "chats" && <div role="status" className="py-2 text-center text-xs text-mist" data-pull-refresh="">
          {refreshReady ? t("Release to refresh") : t("Refreshing chats…")}
        </div>}
        {/* Saved Messages: your personal space, pinned above everything. */}
        {tab === "chats" && folder === "inbox" && !q && (
          <button
            onClick={openSaved}
            aria-pressed={savedChat ? activeId === savedChat.id : false}
            className={`mx-1 flex w-[calc(100%-8px)] items-center gap-3 rounded-xl px-2.5 py-2 text-start transition-colors ${
              savedChat && activeId === savedChat.id
                ? "chat-row-active"
                : "hover:bg-hover active:bg-hover-2"
            }`}
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent">
              <BookmarkIcon />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold text-ink">
                {t("Saved Messages")}
              </span>
              <span className="block truncate text-[12px] text-fog">
                {t("your notes, links and media")}
              </span>
            </span>
          </button>
        )}

        {/*
          Archived chats: hidden above the list, dragged into view by pulling
          the list down. It occupies zero space when closed, so the normal chat
          list is unchanged.
        */}
        {tab === "chats" && folder !== "archive" ? (
          <div
            style={{
              height: archiveHeight,
              transition: archiveDragging ? "none" : "height 200ms cubic-bezier(0.22,1,0.36,1)",
            }}
            className="overflow-hidden"
          >
            <button
              onClick={enterArchive}
              // Keyboard users cannot "pull down", so focusing the row reveals
              // it. Without this, tabbing would land on a zero-height control.
              onFocus={expandArchive}
              aria-label={
                archivedCount
                  ? `Archived chats, ${archivedCount} ${archivedCount === 1 ? "conversation" : "conversations"}`
                  : "Archived chats"
              }
              style={{ height: ARCHIVE_ROW_HEIGHT }}
              className="mx-1 flex w-[calc(100%-8px)] items-center gap-3 rounded-xl px-2.5 text-start transition-colors hover:bg-hover active:bg-hover-2"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-elev text-mist">
                <ArchiveGlyph />
              </span>
              <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-ink/90">
                {t("Archived Chats")}
              </span>
              {archivedCount ? (
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-pressed px-1.5 text-[11px] font-semibold tabular-nums text-mist">
                  {archivedCount}
                </span>
              ) : null}
            </button>
          </div>
        ) : null}

        {tab === "contacts" ? (
          !contacts ? (
            <ChatListSkeleton label="Loading contacts" />
          ) : contactList.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-fog">
              {q ? `No contacts match “${query}”.` : localizedUi("No saved contacts yet. Add some from the menu → Contacts.")}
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
                      className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition-colors hover:bg-hover active:bg-hover-2 disabled:opacity-60"
                    >
                      <Avatar
                        label={title}
                        src={c.image}
                        size={46}
                        online={c.isOnline}
                        presence={c.presence}
                        decoration={c.avatarDecoration}
                      />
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
          <ChatListSkeleton label="Loading chats" />
        ) : /*
             A brand-new account, which is also every account's first screen
             after signing up. Only the inbox with no filter: searching says
             "nothing matched", and the archive saying "start a chat" would be
             instructions for the wrong screen.
           */
          chats.length === 0 && folder === "inbox" && !query ? (
          <ChatListEmptyState
            onNewChat={onNewChat}
            onFindPeople={() => setTab("contacts")}
          />
        ) : (
          <>
            {filtered.length === 0 && query ? (
              archivedHits.length === 0 && (
                <div className="px-4 py-6 text-center text-sm text-fog">
                  <PersianText text={"No chats match “"} />{query}”.
                </div>
              )
            ) : filtered.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm leading-relaxed text-fog">
                {folder === "archive"
                  ? localizedUi("Nothing archived yet — archiving keeps a chat out of your inbox without deleting it.")
                  : localizedUi("No chats in this folder yet.")}
              </div>
            ) : (
              <ChatList
                chats={filtered}
                activeId={activeId}
                onSelect={onSelect}
                onOpen={onOpen}
                reorderPinned={showPinnedReorder}
              />
            )}

            {archivedHits.length > 0 && (
              <div className="pt-2">
                <div className="flex items-center gap-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-fog">
                  <Trans text={"Archived"} />
                </div>
                <ChatList
                  chats={archivedHits}
                  activeId={activeId}
                  onSelect={onSelect}
                  onOpen={onOpen}
                />
              </div>
            )}

            {searchingMessages && (
              <div className="pt-2">
                <div className="flex items-center gap-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-fog">
                  <Trans text={"Messages"} />
                  {hitsLoading && <span className="normal-case tracking-normal"><Trans text={"searching…"} /></span>}
                </div>
                {hits.length === 0 ? (
                  !hitsLoading && (
                    <div className="px-4 py-4 text-center text-sm text-fog">
                      <PersianText text={"No messages match “"} />{query}”.
                    </div>
                  )
                ) : (
                  <ul>
                    {hits.map((hit) => (
                      <li key={hit.id}>
                        <MessageHitRow
                          hit={hit}
                          term={q}
                          onOpen={() => openHit(hit.chatId, hit.id)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {folderEditorOpen && <FolderEditor chats={chats} onClose={() => { setFolderEditorOpen(false); setFolder("inbox"); }} />}

      {/* Footer: Discord-style self user bar & quick status switcher */}
      <DiscordUserBar
        me={me}
        onEditProfile={onMyProfile}
        onOpenSettings={onOpenSettings}
        onViewSelfProfile={onViewSelfProfile}
      />
    </div>
  );
}

/**
 * The loading shape of the list: four rows with the same rhythm as real ones, so
 * the column does not jump when the data lands.
 *
 * `role="status"` and the label are the part that is not decoration. This is the
 * only thing on screen while the list loads, and four pulsing boxes announce
 * nothing to a screen reader — the column reads as EMPTY, which is the opposite
 * of "not known yet". The rows themselves are `aria-hidden`: a label plus four
 * nameless skeletons is the honest description.
 */
function ChatListSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="space-y-2 p-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} aria-hidden className="flex items-center gap-3 rounded-xl p-2">
          <div className="h-[52px] w-[52px] animate-pulse rounded-full bg-elev" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-1/3 animate-pulse rounded-full bg-elev" />
            <div className="h-3 w-2/3 animate-pulse rounded-full bg-elev/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * What the chat column shows before the account has a single conversation.
 *
 * The column was not silent before this: `ChatList` renders "No conversations
 * yet — tap the pencil above to message someone" when it is handed nothing. What
 * it lacked was the two things a person needs at that moment — a button, and the
 * fact that their contacts are one tab away — and the same line was wrong in the
 * archive, where "tap the pencil to message someone" is advice for the inbox.
 *
 * The actions mirror the header's, repeated here so the empty state teaches them
 * instead of relying on the person noticing a pencil icon.
 */
function ChatListEmptyState({
  onNewChat,
  onFindPeople,
}: {
  onNewChat: () => void;
  onFindPeople: () => void;
}) {
  /*
   * 4.22 — this used to be its own drawing, its own glow, its own two buttons
   * and its own spacing. It is the same component every other empty screen uses
   * now, with the chat drawing and the two paths; what is left here is the
   * wording, because this is the one state that has to teach the product.
   */
  return (
    <EmptyState
      art="chats"
      title="No chats yet"
      body="Start a conversation with the pencil, or save notes to yourself in Saved Messages above."
      action={{ label: "New chat", onClick: onNewChat }}
      secondary={{ label: "Find people in Contacts", onClick: onFindPeople }}
    />
  );
}

const MESSAGE_FILTER_KINDS: Array<{ value: NonNullable<MessageSearchFilters["has"]>; label: string }> = [
  { value: "photo", label: "Photos" },
  { value: "video", label: "Videos" },
  { value: "voice", label: "Voice" },
  { value: "file", label: "Files" },
  { value: "link", label: "Links" },
];

/**
 * The message-search filter row: a media-kind picker, a sender box and a date
 * window. Rendered only while the server-side message search is active, so it
 * never changes the plain chat filter.
 */
function MessageSearchFiltersBar({
  has,
  onHas,
  from,
  onFrom,
  after,
  onAfter,
  before,
  onBefore,
  onClear,
}: {
  has?: MessageSearchFilters["has"];
  onHas: (kind: MessageSearchFilters["has"] | undefined) => void;
  from: string;
  onFrom: (value: string) => void;
  after: string;
  onAfter: (value: string) => void;
  before: string;
  onBefore: (value: string) => void;
  onClear: () => void;
}) {
  const translateStaticLabel = usePersianText();
  const anyActive = Boolean(has || from.trim() || after || before);
  const chipClass = (active: boolean) =>
    `rounded-full border px-2.5 py-1 text-[12px] font-semibold transition-colors ${
      active
        ? "border-accent/60 bg-accent/10 text-accent"
        : "border-line bg-panel-2 text-mist hover:text-ink"
    }`;

  return (
    <div className="px-3 pb-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={translateStaticLabel("Search by attachment type")}>
        {MESSAGE_FILTER_KINDS.map((kind) => {
          const active = has === kind.value;
          return (
            <button
              key={kind.value}
              onClick={() => onHas(active ? undefined : kind.value)}
              aria-pressed={active}
              className={chipClass(active)}
            >
              {kind.label}
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <input
          value={from}
          onChange={(e) => onFrom(e.target.value)}
          dir="auto" placeholder={translateStaticLabel("From user…")}
          aria-label={translateStaticLabel("Filter by sender")}
          className="min-w-0 flex-1 rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-[13px] text-ink placeholder:text-fog focus:border-accent/60 focus:outline-none"
        />
        <input
          type="date"
          value={after}
          onChange={(e) => onAfter(e.target.value)}
          aria-label={translateStaticLabel("Sent after")}
          className="rounded-lg border border-line bg-panel-2 px-2 py-1 text-[12px] text-ink focus:border-accent/60 focus:outline-none"
        />
        <input
          type="date"
          value={before}
          onChange={(e) => onBefore(e.target.value)}
          aria-label={translateStaticLabel("Sent before")}
          className="rounded-lg border border-line bg-panel-2 px-2 py-1 text-[12px] text-ink focus:border-accent/60 focus:outline-none"
        />
        {anyActive && (
          <button
            onClick={onClear}
            aria-label={translateStaticLabel("Clear filters")}
            className="rounded-lg px-2 py-1 text-[12px] font-semibold text-mist transition-colors hover:text-ink"
          >
            <Trans text={"Clear"} />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * A chip that is one of a mutually exclusive set (Chats/Contacts, inbox/folder).
 *
 * `aria-pressed` is what makes the difference legible to a screen reader: the
 * fill colour was the only signal, so "Chats · Contacts" announced as two
 * identical buttons and the person had no way to know which view they were in.
 *
 * Not `role="tab"`: a tab needs a `tabpanel` to point at with `aria-controls`,
 * and these switch the whole column rather than a labelled region, so the
 * simpler pressed-button semantics say the true thing without inventing a
 * relationship the DOM does not have.
 */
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
      aria-pressed={active}
      style={{ minHeight: CHIP_MIN_HEIGHT }}
      className={`inline-flex items-center rounded-full px-3.5 text-xs font-semibold transition-colors ${
        active ? "bg-accent text-white shadow-sm" : "text-mist hover:text-ink hover:bg-hover"
      }`}
    >
      {children}
    </button>
  );
}

function ArchiveGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </svg>
  );
}

function BackChevron() {
  return (
    <svg className="rtl-mirror" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m15 18-6-6 6-6" />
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
