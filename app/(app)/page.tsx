"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { ChatListSidebar } from "@/components/chat/ChatListSidebar";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { NewChatModal } from "@/components/chat/NewChatModal";
import { NewGroupModal } from "@/components/chat/NewGroupModal";
import { NewChannelModal } from "@/components/chat/NewChannelModal";
import { MenuDrawer } from "@/components/chat/MenuDrawer";
import { CallPreflight } from "@/components/groups/CallPreflight";
import { RemindersInbox } from "@/components/chat/RemindersInbox";
import { GroupInfoModal } from "@/components/groups/GroupInfoModal";
import { GroupMemberSidebar } from "@/components/groups/GroupMemberSidebar";
import {
  GroupVoiceLounge,
  IncomingCallBanner,
  OutgoingCallScreen,
} from "@/components/groups/GroupVoiceLounge";
import { GroupTopicsBar } from "@/components/groups/GroupTopicsBar";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { ChatCollabBar } from "@/components/chat/ChatCollabBar";
import { ChatThemeSheet } from "@/components/chat/ChatThemeSheet";
import { ChannelInfoModal } from "@/components/groups/ChannelInfoModal";
import { chatTitle, userLabel } from "@/lib/chat-format";
import { useChatTheme } from "@/lib/chat-themes";
import { startDirectCall } from "@/lib/voice-room-rtc";
/*
 * 6.10 — the five heaviest surfaces nobody needs on first paint.
 *
 * They are all MODALS or full-screen routes behind an explicit tap (Settings is
 * 1,911 lines, Edit Profile 2,412, Security 745, Contacts 612, Discover 115), and
 * every one of them was in the chat route's initial chunk: the critical path
 * downloaded a settings form before it could draw a message. `dynamic` with
 * `ssr: false` keeps them out of the shared bundle and loads the chunk on the
 * open flag — the same treatment Music and Games already had.
 */
const EditProfileModal = dynamic(
  () => import("@/components/profile/EditProfileModal").then((m) => m.EditProfileModal),
  { ssr: false }
);
const ContactsModal = dynamic(
  () => import("@/components/contacts/ContactsModal").then((m) => m.ContactsModal),
  { ssr: false }
);
const DiscoverChannelsModal = dynamic(
  () => import("@/components/channels/DiscoverChannelsModal").then((m) => m.DiscoverChannelsModal),
  { ssr: false }
);
import { CommandPaletteHost } from "@/components/chat/CommandPalette";
import { ShortcutsHost } from "@/components/ShortcutsSheet";
import { GlobalSearchHost } from "@/components/GlobalSearchSheet";
import { ActivityPanel, useActivityUnread } from "@/components/ActivitySheet";
import type { HeroFrom } from "@/components/motion/hero";
import { OnboardingCoach } from "@/components/OnboardingCoach";
import { InstallPrompt } from "@/components/InstallPrompt";
import { PerfHud } from "@/components/dev/PerfHud";
import { ContactProfileModal } from "@/components/profile/ContactProfileModal";
import { ProfileCardProvider } from "@/components/profile/ProfileCardProvider";
import {
  useChats,
  useCreateSecretChat,
  useMe,
  usePresenceHeartbeat,
  useRecoverTwoStep,
  useSecretKeyPublisher,
} from "@/lib/chat-queries";
import { toastBad } from "@/lib/ui-toast";
import { syncPushRegistration } from "@/lib/notifications";
import { useCurrentUserId } from "@/lib/current-user";
import { useMainPaneBack } from "@/components/use-back-navigation";
import { usePrefs } from "@/components/providers";
import { DEFAULT_CHAT_PREFS, type ChatPrefs } from "@/lib/app-prefs";
import { chatListClass } from "@/components/pane-layout";
import { SidebarResizeHandle, useSidebarWidth } from "@/components/chat/SidebarResizeHandle";
import { useSurfaceThemeColor } from "@/components/use-surface-theme-color";
import {
  useMessageNotifications,
  useUnreadBadge,
  useUnreadTotal,
} from "@/lib/use-notifications";

/** Music UI is code-split so the chat critical path never loads provider code. */
const MusicSurface = dynamic(
  () => import("@/components/music/MusicSurface").then((m) => m.MusicSurface),
  { ssr: false }
);

/** Same treatment for the games hub: boards and hub lists are not chat-critical. */
const GamesSurface = dynamic(
  () => import("@/components/games/GameLibraryHub").then((m) => m.GameLibraryHub),
  { ssr: false }
);

const InChatGameBoard = dynamic(
  () => import("@/components/games/GameBoardSurface").then((m) => m.GameBoardSurface),
  { ssr: false }
);

/**
 * Same treatment for the staff panel, and for a sharper reason: it is the one
 * screen in the app that only a couple of accounts will ever open, so shipping its
 * markup to every member's first load buys nothing. `dynamic` keeps it out of the
 * shared chunk; the panel itself still issues no request for a member (see
 * components/admin/StaffPanel.tsx).
 */
const StaffPanel = dynamic(
  () => import("@/components/admin/StaffPanel").then((m) => m.StaffPanel),
  { ssr: false }
);

export default function ChatApp() {
  const localizedUi = useUiText();
  const router = useRouter();
  // Provided by app/(app)/layout.tsx from the already-validated server session.
  const currentUserId = useCurrentUserId();
  const sidebarWidth = useSidebarWidth();

  // Mark this user online + keep last-seen fresh (privacy settings gate who sees it).
  usePresenceHeartbeat();
  // Repair the Web Push registration if the server has forgotten it (see
  // syncPushRegistration). Fire-and-forget: this is a background tidy-up, and the
  // result only matters to a user who is about to open the settings toggle, which
  // re-reads the state itself.
  useEffect(() => {
    void syncPushRegistration();
  }, []);
  const { data: me } = useMe();
  const { replacePrefs } = usePrefs();
  React.useEffect(() => {
    if (!me?.prefs) return;
    replacePrefs({ ...DEFAULT_CHAT_PREFS, ...(me.prefs as Partial<ChatPrefs>) } as ChatPrefs);
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [groupInfoChatId, setGroupInfoChatId] = useState<string | null>(null);
  const [channelInfoChatId, setChannelInfoChatId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const activityUnread = useActivityUnread();
  // Shared-element transitions (7.3): the tapped source's rect, consumed by
  // the target that mounts next (header avatar, profile hero, media stage).
  const [chatHeroFrom, setChatHeroFrom] = useState<HeroFrom | null>(null);
  const [profileHeroFrom, setProfileHeroFrom] = useState<HeroFrom | null>(null);
  const [activityChat, setActivityChat] = useState<string | null>(null);
  const [pendingCall, setPendingCall] = useState<{ chatId: string; peerId: string; withVideo: boolean } | null>(null);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  /** Music is a mode of the main pane, not a route — same pattern as opening a chat. */
  const [musicOpen, setMusicOpen] = useState(false);
  /** Games too: a hub pane, mutually exclusive with a chat and with Music. */
  const [gamesOpen, setGamesOpen] = useState(false);
  const [initialGameId, setInitialGameId] = useState<string | null>(null);
  /**
   * Staff & permissions. Lifted to the shell rather than kept inside MenuDrawer
   * because the drawer unmounts on close, which would take the panel with it — the
   * same reason `settingsOpen` lives here.
   */
  const [staffOpen, setStaffOpen] = useState(false);
  const [editProfile, setEditProfile] = useState(false);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  const [groupSidebarOpen, setGroupSidebarOpen] = useState(true);
  const [voiceLoungeExpanded, setVoiceLoungeExpanded] = useState(false);
  const [inChatGameId, setInChatGameId] = useState<string | null>(null);
  const [themeSheetChatId, setThemeSheetChatId] = useState<string | null>(null);
  const activeChatIdRef = React.useRef<string | null>(null);
  const surfaceModeRef = React.useRef({ musicOpen: false, gamesOpen: false });
  const meRef = React.useRef(me);
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    surfaceModeRef.current = { musicOpen, gamesOpen };
    meRef.current = me;
  }, [activeChatId, musicOpen, gamesOpen, me]);
  const activeChatTheme = useChatTheme(activeChatId);
  /** Lifted so a #hashtag tapped inside a message can drive the sidebar search. */
  const [searchTerm, setSearchTerm] = useState("");
  /**
   * A search result the thread should land on.
   *
   * Opening a hit used to stop at "open the chat", which drops you at the newest
   * message and leaves you to find the one you searched for. The chat id rides
   * along so a request meant for one conversation cannot fire in another after
   * the user navigates on.
   */
  const [jumpRequest, setJumpRequest] = useState<{
    chatId: string;
    messageId: string;
    token: number;
  } | null>(null);

  const { data: chats = [], isLoading, isError, error, refetch } = useChats();

  // Share-from-player can jump into a chat without ChatWindow owning the picker.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId;
      if (!chatId) return;
      setMusicOpen(false);
      setGamesOpen(false);
      setInitialGameId(null);
      setInChatGameId(null);
      setChatHeroFrom(null);
      setActiveChatId(chatId);
    };
    const onOpenGame = (e: Event) => {
      const gameId = (e as CustomEvent<{ gameId?: string }>).detail?.gameId;
      if (
        gameId &&
        activeChatIdRef.current &&
        !surfaceModeRef.current.musicOpen &&
        !surfaceModeRef.current.gamesOpen
      ) {
        // Keep the user inside their active conversation with an in-chat board!
        setInChatGameId(gameId);
        return;
      }
      setActiveChatId(null);
      setMusicOpen(false);
      setGamesOpen(true);
      setInitialGameId(gameId ?? null);
    };
    const onStartCall = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          chatId?: string;
          peerId?: string | null;
          withVideo?: boolean;
        }>
      ).detail;
      if (!detail?.chatId || !currentUserId || !detail.peerId) return;
      setPendingCall({ chatId: detail.chatId, peerId: detail.peerId, withVideo: Boolean(detail.withVideo) });
    };
    const onOpenChatTheme = (e: Event) => {
      const cid =
        (e as CustomEvent<{ chatId?: string }>).detail?.chatId ??
        activeChatIdRef.current;
      if (cid) setThemeSheetChatId(cid);
    };
    const onOpenActivity = (e: Event) => {
      const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId;
      setActivityChat(chatId ?? null); setRemindersOpen(true);
    };
    window.addEventListener("matchat:open-activity", onOpenActivity as EventListener);
    window.addEventListener("matchat:open-chat", onOpen as EventListener);
    window.addEventListener("matchat:open-game", onOpenGame as EventListener);
    window.addEventListener("matchat:start-call", onStartCall as EventListener);
    window.addEventListener(
      "matchat:open-chat-theme",
      onOpenChatTheme as EventListener
    );
    /*
     * The jump switchboard, for the command palette and keyboard shortcuts.
     * These are the same window events the composer, the header and the drawer
     * already dispatch; the palette only needs a typed way to pull the lever.
     */
    const onOpenSettings = (e: Event) => {
      const page = (e as CustomEvent<{ page?: string }>).detail?.page;
      const allowed = ["home", "account", "chat", "privacy", "blocked", "devices", "themes", "notifications"];
      router.push(page && allowed.includes(page) && page !== "home" ? `/settings/${page}` : "/settings");
    };
    const onOpenContacts = () => setContactsOpen(true);
    const onOpenDiscover = () => setDiscoverOpen(true);
    const onOpenProfileEdit = () => setEditProfile(true);
    const onNewChat = () => setShowNew(true);
    const onOpenMusic = () => {
      setActiveChatId(null);
      setGamesOpen(false);
      setInitialGameId(null);
      setMusicOpen(true);
    };
    const onOpenGames = () => {
      setActiveChatId(null);
      setMusicOpen(false);
      setInitialGameId(null);
      setGamesOpen(true);
    };
    window.addEventListener("matchat:open-settings", onOpenSettings as EventListener);
    window.addEventListener("matchat:open-contacts", onOpenContacts);
    window.addEventListener("matchat:open-discover", onOpenDiscover);
    window.addEventListener("matchat:open-profile-edit", onOpenProfileEdit);
    window.addEventListener("matchat:new-chat", onNewChat);
    window.addEventListener("matchat:open-music", onOpenMusic);
    window.addEventListener("matchat:open-games", onOpenGames);
    const onToggleSidebar = () => setGroupSidebarOpen((v) => !v);
    const onToggleVoice = () => setVoiceLoungeExpanded((v) => !v);
    window.addEventListener("matchat:toggle-group-sidebar", onToggleSidebar);
    window.addEventListener("matchat:toggle-voice-lounge", onToggleVoice);
    return () => {
      window.removeEventListener("matchat:open-activity", onOpenActivity as EventListener);
      window.removeEventListener("matchat:open-chat", onOpen as EventListener);
      window.removeEventListener("matchat:open-game", onOpenGame as EventListener);
      window.removeEventListener("matchat:start-call", onStartCall as EventListener);
      window.removeEventListener(
        "matchat:open-chat-theme",
        onOpenChatTheme as EventListener
      );
      window.removeEventListener("matchat:open-settings", onOpenSettings as EventListener);
      window.removeEventListener("matchat:open-contacts", onOpenContacts);
      window.removeEventListener("matchat:open-discover", onOpenDiscover);
      window.removeEventListener("matchat:open-profile-edit", onOpenProfileEdit);
      window.removeEventListener("matchat:new-chat", onNewChat);
      window.removeEventListener("matchat:open-music", onOpenMusic);
      window.removeEventListener("matchat:open-games", onOpenGames);
      window.removeEventListener("matchat:toggle-group-sidebar", onToggleSidebar);
      window.removeEventListener("matchat:toggle-voice-lounge", onToggleVoice);
    };
  }, [currentUserId, router]);

  // Publish this device's public key for every secret chat in the list, so the
  // counterpart can derive the shared key as soon as the app is open — not only
  // once they open the specific chat. Idempotent and fire-and-forget.
  useSecretKeyPublisher(chats);

  const createSecretChat = useCreateSecretChat();
  const startSecretChat = (userId: string) => {
    createSecretChat.mutate(userId, {
      onSuccess: ({ id }) => {
        setChatHeroFrom(null);
        setActiveChatId(id);
        void refetch();
      },
      onError: (err) => toastBad((err as Error)?.message || "Couldn't start a secret chat"),
    });
  };

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  // Unread badge in the tab title/favicon, and desktop notifications for chats
  // the user is not currently reading. Both ride the chat list, which the SSE
  // stream already keeps current — no extra polling.
  const unreadTotal = useUnreadTotal(chats);
  useUnreadBadge(unreadTotal);
  useMessageNotifications({
    chats,
    activeChatId,
    enabled: (me?.notificationsEnabled ?? true) && me?.presenceStatus !== "dnd",
  });

  // Deep link from a clicked notification: /?chat=<id> opens that thread once
  // the list has loaded, then the query param is dropped so a refresh does not
  // yank the user back.
  const deepLinked = React.useRef(false);
  /**
   * Set when a deep link asks for the composer to take focus — the
   * notification "Reply" action. A counter rather than a boolean because the
   * same chat can be asked twice, and an unchanged prop would not re-fire.
   *
   * It names the chat it was asked for, the same way `jumpRequest` does. A bare
   * counter stays non-zero for the rest of the session, so every thread opened
   * afterwards would be handed an "unanswered" request and take focus — which
   * on a phone means the keyboard jumping up on every chat you tap.
   */
  const [focusRequest, setFocusRequest] = React.useState<{ chatId: string; token: number } | null>(null);
  /**
   * 7.7 — text handed over by the OS share sheet, waiting for a chat.
   *
   * `/share` shows the payload and links back here with it in the query; the
   * composer takes it once a conversation is open. It is held in state rather
   * than written into a draft immediately because there is no chat yet at the
   * moment the link is followed — and a draft belongs to a conversation, not to
   * the window.
   */
  const [sharedText, setSharedText] = React.useState<string | null>(null);
  const sharedConsumed = React.useRef(false);
  React.useEffect(() => {
    if (sharedConsumed.current) return;
    const params = new URLSearchParams(window.location.search);
    const shared = params.get("share");
    if (!shared) return;
    sharedConsumed.current = true;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    /*
     * Deferred out of the effect body for the same reason the deep link above
     * is queued: reading the URL is a reaction to navigation, not state the
     * first render depends on, and setting it synchronously here would cascade
     * a second render pass before anything is on screen.
     */
    queueMicrotask(() => setSharedText(shared.slice(0, 2000)));
  }, []);
  React.useEffect(() => {
    if (deepLinked.current || chats.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("chat");
    if (!wanted) return;
    deepLinked.current = true;
    const wantsFocus = params.get("focus") === "1";
    // A message-level deep link (`/?chat=<id>&m=<messageId>`) lands on the
    // bubble and flashes it, not merely at the top of the thread: this is what
    // "Copy link to message" produces, and a link that opens the conversation
    // but not the message is not a link to the message.
    const wantedMessage = params.get("m");
    /*
     * Drop the query string, keep the ENTRY's state.
     *
     * `replaceState` is what makes a refresh stay put instead of re-opening the
     * chat, but an empty state object throws away whatever the router (and, a line
     * below, the main pane's back-button entry) put on this entry. Replacing the
     * URL is the whole intent here; the state is not ours to discard.
     */
    window.history.replaceState(window.history.state, "", window.location.pathname);
    // Deferred out of the effect body: opening a thread is a reaction to the
    // URL, not state the render depends on, and setting it synchronously here
    // would cascade a second render pass.
    if (chats.some((c) => c.id === wanted)) {
      queueMicrotask(() => {
        setChatHeroFrom(null);
        setActiveChatId(wanted);
        if (wantedMessage) {
          setJumpRequest({ chatId: wanted, messageId: wantedMessage, token: Date.now() });
        }
        if (wantsFocus) setFocusRequest((prev) => ({ chatId: wanted, token: (prev?.token ?? 0) + 1 }));
      });
    }
  }, [chats]);

  // Responsive: on phones the list is replaced by the thread (or Music, or
  // Games) once open. Both surfaces are main-pane modes, same as a chat — back
  // returns instantly, and playback (or the game's realtime stream) continues.
  const showList = !activeChatId && !musicOpen && !gamesOpen;
  const showMain = !!activeChatId || musicOpen || gamesOpen;

  /**
   * Music and Games take the whole window, at every width — the chat list is
   * not merely hidden on a phone but closed on a desktop too.
   *
   * Both panes are things you DO in there, not lists you glance at beside a
   * conversation: a pool table is 2:1 and a phone held sideways is already
   * ≥768px wide, so a 340px list left standing next to it cost the board a
   * third of the screen exactly when every pixel of felt mattered. The panes
   * keep their own back arrow (and the shell keeps its history entry), so
   * closing the list traps nobody — and the width is what lets the two panes
   * lay themselves out as the full-bleed surfaces they are.
   */
  const focusActive = focusMode && !!activeChatId && !musicOpen && !gamesOpen;
  useEffect(() => {
    if (!focusActive) return;
    const onKey = (event: KeyboardEvent) => {
      // An open dialog/menu owns Escape before the layout does.
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      setFocusMode(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [focusActive]);
  const immersivePane = musicOpen || gamesOpen;
  useSurfaceThemeColor(immersivePane);

  /**
   * Give that main pane a real history entry, so a phone's back button closes
   * the thread instead of leaving the app. Without this the pane was React
   * state only: the browser had nothing to pop, and back exited MatChat.
   * Switching chat → chat keeps the single entry, so back always lands on the
   * chat list rather than replaying every conversation opened since launch.
   */
  useMainPaneBack(showMain, () => {
    setFocusMode(false);
    setActiveChatId(null);
    setMusicOpen(false);
    setGamesOpen(false);
  });

  return (
    <ProfileCardProvider
      onOpenFullProfile={(uid) => { setProfileHeroFrom(null); setProfileUserId(uid); }}
      onEditSelfProfile={() => setEditProfile(true)}
    >
      <div
        className={chatListClass({ showList, immersive: immersivePane || focusActive })}
        style={{ "--chat-list-width": `${sidebarWidth.width}px` } as React.CSSProperties}
      >
        <ChatListSidebar
          chats={chats}
          activeId={activeChatId ?? undefined}
          onSelect={(id, heroFrom) => {
            setMusicOpen(false);
            setGamesOpen(false);
            setChatHeroFrom(heroFrom ?? null);
            setActiveChatId(id);
          }}
          onOpen={(c) => { if (c.peer) { setProfileHeroFrom(null); setProfileUserId(c.peer.id); } }}
          onNewChat={() => setShowNew(true)}
          onMenu={() => setMenuOpen(true)}
          onMyProfile={() => setEditProfile(true)}
          onOpenSettings={() => router.push("/settings")}
          onViewSelfProfile={(uid) => { setProfileHeroFrom(null); setProfileUserId(uid); }}
          loading={isLoading}
          searchTerm={searchTerm}
          onSearchTermChange={setSearchTerm}
          onOpenHit={(chatId, messageId) => {
            setMusicOpen(false);
            setGamesOpen(false);
            setChatHeroFrom(null);
            setActiveChatId(chatId);
            // A fresh token every time: tapping the same result twice has to
            // scroll to it twice.
            setJumpRequest({ chatId, messageId, token: Date.now() });
          }}
        />
      </div>

      {!immersivePane && !focusActive && <SidebarResizeHandle width={sidebarWidth.width} onChange={sidebarWidth.change} />}

      <div
        className={`${
          showMain ? "flex " : "hidden "
        }md:flex h-full min-w-0 flex-1 flex-col`}
      >
        {musicOpen ? (
          <MusicSurface
            onBack={() => setMusicOpen(false)}
          />
        ) : gamesOpen ? (
          <GamesSurface onBack={() => { setGamesOpen(false); setInitialGameId(null); }} initialGameId={initialGameId} />
        ) : (
          <>
            {isError && !activeChat && (
              <div className="m-4 flex items-center gap-3 rounded-xl bg-danger/10 p-3 text-sm text-danger">
                <span className="flex-1">{(error as Error)?.message ?? localizedUi("Couldn't load conversations")}</span>
                <button onClick={() => refetch()} className="font-semibold underline">
                  <PersianText text={"Retry"} />
                </button>
              </div>
            )}

            {!activeChat && (
              <GroupVoiceLounge
                chatId={null}
                currentUserId={currentUserId}
                expanded={false}
                onClosePanel={() => setVoiceLoungeExpanded(false)}
              />
            )}

            {activeChatId && activeChat ? (
              <div
                className="relative flex min-h-0 flex-1 overflow-hidden"
                style={{
                  ...(activeChatTheme.wallpaperCss
                    ? { backgroundImage: activeChatTheme.wallpaperCss }
                    : {}),
                  ...(activeChatTheme.accentHex
                    ? ({ "--color-accent": activeChatTheme.accentHex } as React.CSSProperties)
                    : {}),
                  ...(activeChatTheme.outBubbleHex
                    ? ({ "--color-out-bubble": activeChatTheme.outBubbleHex } as React.CSSProperties)
                    : {}),
                }}
              >
                <div className="flex min-w-0 flex-1 flex-col">
                  <ChatWindow
                    chatId={activeChat.id}
                    chat={activeChat}
                    heroFrom={chatHeroFrom}
                    focusMode={focusActive}
                    onToggleFocus={() => setFocusMode((value) => !value)}
                    focusComposerToken={focusRequest?.chatId === activeChat.id ? focusRequest.token : 0}
                    initialDraft={sharedText ?? undefined}
                    onDraftConsumed={() => setSharedText(null)}
                    jumpRequest={
                      jumpRequest?.chatId === activeChat.id
                        ? { messageId: jumpRequest.messageId, token: jumpRequest.token }
                        : null
                    }
                    currentUserId={currentUserId ?? undefined}
                    onBack={() => {
                      setInChatGameId(null);
                      setFocusMode(false);
                      setActiveChatId(null);
                    }}
                    onOpenProfile={(heroFrom) => {
                      setProfileHeroFrom(heroFrom ?? null);
                      if (activeChat.peer) setProfileUserId(activeChat.peer.id);
                      else if (activeChat.type === "channel") setChannelInfoChatId(activeChat.id);
                      else if (activeChat.type === "group") setGroupInfoChatId(activeChat.id);
                      else setEditProfile(true);
                    }}
                    onOpenMemberProfile={(userId) => { setProfileHeroFrom(null); setProfileUserId(userId); }}
                    onSearch={(term) => {
                      setSearchTerm(term);
                      // On a phone the thread covers the sidebar; show the results.
                      setActiveChatId(null);
                    }}
                    subHeader={
                      <>
                        <GroupVoiceLounge
                          chatId={
                            activeChat.type === "group" || activeChat.type === "direct"
                              ? activeChat.id
                              : null
                          }
                          groupName={
                            activeChat.type === "direct"
                              ? chatTitle(activeChat)
                              : activeChat.name
                          }
                          isDirect={activeChat.type === "direct"}
                          currentUserId={currentUserId}
                          expanded={voiceLoungeExpanded}
                          onClosePanel={() => setVoiceLoungeExpanded(false)}
                        />
                        {activeChat.type === "group" && (
                          <GroupTopicsBar chatId={activeChat.id} />
                        )}
                        {activeChat.type !== "secret" &&
                          activeChat.type !== "channel" && (
                            <ChatCollabBar
                              chatId={activeChat.id}
                              currentUserId={currentUserId}
                            />
                          )}
                      </>
                    }
                  />
                </div>
                {inChatGameId ? (
                  <div className="fixed inset-0 z-[58] flex flex-col bg-bg lg:static lg:z-auto lg:w-[min(52%,580px)] lg:shrink-0 lg:border-s lg:border-line">
                    <InChatGameBoard
                      gameId={inChatGameId}
                      onBack={() => setInChatGameId(null)}
                    />
                  </div>
                ) : activeChat.type === "group" && groupSidebarOpen ? (
                  <>
                    <div className="hidden lg:flex">
                      <GroupMemberSidebar
                        chatId={activeChat.id}
                        open={true}
                        onClose={() => setGroupSidebarOpen(false)}
                      />
                    </div>
                    <div
                      className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[2px] lg:hidden"
                      onClick={() => setGroupSidebarOpen(false)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setGroupSidebarOpen(false);
                        }
                      }}
                      role="presentation"
                    >
                      <div
                        className="h-full max-w-[85vw]"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                        role="presentation"
                      >
                        <GroupMemberSidebar
                          chatId={activeChat.id}
                          open={true}
                          onClose={() => setGroupSidebarOpen(false)}
                        />
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
            ) : !activeChatId ? (
              <EmptyState hasError={isError} />
            ) : null}
          </>
        )}
      </div>

      <OutgoingCallScreen name={activeChat ? chatTitle(activeChat) : "Call"} />

      {/* Incoming 1:1 voice / video call screen */}
      <IncomingCallBanner
        currentUserId={currentUserId}
        onAcceptOpenChat={(cid: string) => {
          setMusicOpen(false);
          setGamesOpen(false);
          setChatHeroFrom(null);
          setActiveChatId(cid);
          setVoiceLoungeExpanded(true);
        }}
      />

      {/* Per-Chat Wallpaper & Bubble Theme Picker */}
      <ChatThemeSheet
        chatId={themeSheetChatId}
        open={!!themeSheetChatId}
        onClose={() => setThemeSheetChatId(null)}
      />

      {/* ⌘K and `?`: mounted once each, render nothing until asked. */}
      <CommandPaletteHost />
      <ShortcutsHost />
      {/* One line, once, and never while the app is still being met. */}
      <InstallPrompt />
      {/* 6.13 — dev-only, and only with ?perf=1. Renders nothing otherwise. */}
      <PerfHud />
      <GlobalSearchHost
        onOpenChat={(chatId, messageId) => {
          setMusicOpen(false);
          setGamesOpen(false);
          setChatHeroFrom(null);
          setActiveChatId(chatId);
          if (messageId) setJumpRequest({ chatId, messageId, token: Date.now() });
        }}
      />

      <OnboardingCoach userId={currentUserId} />
      {/* Overlays */}
      <NewChatModal
        open={showNew}
        onClose={() => setShowNew(false)}
        onChatCreated={(id) => {
          setChatHeroFrom(null);
          setActiveChatId(id);
          setShowNew(false);
        }}
      />

      <MenuDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onNewChat={() => setShowNew(true)}
        onNewGroup={() => setShowNewGroup(true)}
        onNewChannel={() => setShowNewChannel(true)}
        onEditProfile={() => setEditProfile(true)}
        onOpenSettings={() => router.push("/settings")}
        onOpenContacts={() => setContactsOpen(true)}
        onOpenDiscover={() => setDiscoverOpen(true)}
        onOpenMusic={() => {
          setActiveChatId(null);
          setGamesOpen(false);
          setMusicOpen(true);
        }}
        onOpenGames={() => {
          setActiveChatId(null);
          setMusicOpen(false);
          setInitialGameId(null);
          setGamesOpen(true);
        }}
        onOpenStaff={() => setStaffOpen(true)}
        onOpenReminders={() => { setActivityChat(null); setRemindersOpen(true); }}
        onOpenActivity={() => setActivityOpen(true)}
        activityUnread={activityUnread}
      />

      {pendingCall && <CallPreflight open initialVideo={pendingCall.withVideo} onClose={() => setPendingCall(null)} onConfirm={(withVideo) => {
        const call = pendingCall; setPendingCall(null);
        if (!currentUserId) return;
        setMusicOpen(false); setGamesOpen(false); setChatHeroFrom(null); setActiveChatId(call.chatId); setVoiceLoungeExpanded(true);
        const self = meRef.current;
        void startDirectCall({ chatId: call.chatId, currentUserId, peerUserId: call.peerId,
          callerName: self ? userLabel(self) : "Caller", callerImage: self?.image ?? null, withVideo,
        }).then((ok) => { if (!ok) toastBad("Could not start call. Check your microphone and connection, then try again."); })
          .catch((err) => toastBad(err instanceof Error ? err.message : "Could not start call"));
      }} />}
      {remindersOpen && <RemindersInbox open userId={currentUserId} chats={chats} initialTab={activityChat ? "calls" : "activity"} chatFilter={activityChat} onClose={() => setRemindersOpen(false)} onOpenMessage={(chatId, messageId) => {
        setMusicOpen(false); setGamesOpen(false); setChatHeroFrom(null); setActiveChatId(chatId);
        setJumpRequest({ chatId, messageId, token: Date.now() });
      }} />}
      <ActivityPanel
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        onOpenMessage={(chatId, messageId) => {
          setMusicOpen(false); setGamesOpen(false); setChatHeroFrom(null); setActiveChatId(chatId);
          setJumpRequest({ chatId, messageId, token: Date.now() });
        }}
        onOpenChat={(chatId) => {
          setMusicOpen(false); setGamesOpen(false); setChatHeroFrom(null); setActiveChatId(chatId);
        }}
      />
      <StaffPanel open={staffOpen} onClose={() => setStaffOpen(false)} />

      <NewGroupModal
        open={showNewGroup}
        onClose={() => setShowNewGroup(false)}
        onCreated={(id) => {
          setChatHeroFrom(null);
          setActiveChatId(id);
          setShowNewGroup(false);
        }}
      />

      <GroupInfoModal
        open={!!groupInfoChatId}
        chatId={groupInfoChatId}
        onClose={() => setGroupInfoChatId(null)}
        onOpenProfile={(userId) => {
          setGroupInfoChatId(null);
          setProfileHeroFrom(null);
          setProfileUserId(userId);
        }}
        onLeft={(id) => {
          setGroupInfoChatId(null);
          if (activeChatId === id) setActiveChatId(null);
        }}
      />

      <ChannelInfoModal
        open={!!channelInfoChatId}
        chatId={channelInfoChatId}
        onClose={() => setChannelInfoChatId(null)}
        onOpenProfile={(userId) => {
          setChannelInfoChatId(null);
          setProfileHeroFrom(null);
          setProfileUserId(userId);
        }}
        onLeft={(id) => {
          setChannelInfoChatId(null);
          if (activeChatId === id) setActiveChatId(null);
        }}
      />

      <NewChannelModal
        open={showNewChannel}
        onClose={() => setShowNewChannel(false)}
        onCreated={(id) => {
          setActiveChatId(id);
          setShowNewChannel(false);
        }}
      />

      <EditProfileModal open={editProfile} onClose={() => setEditProfile(false)} />

      <ContactProfileModal
        open={!!profileUserId}
        onClose={() => setProfileUserId(null)}
        userId={profileUserId}
        heroFrom={profileHeroFrom}
        onSelectUser={(uid) => { setProfileHeroFrom(null); setProfileUserId(uid); }}
        onEditSelfProfile={() => setEditProfile(true)}
        onOpenChannel={(id) => {
          setProfileUserId(null);
          void fetch(`/api/channels/${encodeURIComponent(id)}/join`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
            .catch(() => {})
            .finally(() => {
              setActiveChatId(id);
              void refetch();
            });
        }}
        onStartSecretChat={startSecretChat}
      />

      <ContactsModal
        open={contactsOpen}
        onClose={() => setContactsOpen(false)}
        onOpenChat={(id) => {
          setContactsOpen(false);
          setActiveChatId(id);
        }}
      />

      <DiscoverChannelsModal
        open={discoverOpen}
        onClose={() => setDiscoverOpen(false)}
        onJoined={(id) => setActiveChatId(id)}
      />

      <TwoStepGate enabled={!!me?.twoStepEnabled} />
    </ProfileCardProvider>
  );
}

/**
 * Blocks the app until this session has cleared two-step verification.
 *
 * This is the *presentation* of the lock, not the lock itself: the API refuses
 * a locked session with 423 across conversations, contacts, files, settings and
 * every security operation (see requireUnlockedUser and gateTwoStep in
 * lib/api.ts), so dismissing this overlay in dev tools gains nothing — only the
 * unlock endpoint and a few identity reads answer while locked. Previously the component existed but was never rendered, which
 * meant enabling two-step changed nothing anywhere — the control lied.
 */
function TwoStepGate({ enabled }: { enabled: boolean }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [needed, setNeeded] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void fetch("/api/security/two-step")
      .then((r) => r.json())
      .then((body) => {
        if (!cancelled) setNeeded(!!body.enabled && !body.unlocked);
      })
      .catch(() => {
        // Fail closed in the UI as well: if we cannot confirm the session is
        // unlocked, show the prompt rather than silently revealing chats.
        if (!cancelled) setNeeded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  if (!enabled || !needed) return null;
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-canvas/95 p-6 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-panel/90 p-5 shadow-modal backdrop-blur-sm">
        <h2 className="text-lg font-bold text-ink"><PersianText text={"Two-step verification"} /></h2>
        <p className="mt-1 text-sm text-mist"><PersianText text={"Enter your extra password to unlock MatChat on this device."} /></p>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !password) return;
            setBusy(true);
            setError("");
            try {
              const res = await fetch("/api/security/two-step/verify", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password }),
              });
              const body = await res.json().catch(() => null);
              if (!res.ok) {
                setError(
                  res.status === 429
                    ? "Too many attempts. Please wait and try again."
                    : body?.error || "Incorrect password"
                );
                return;
              }
              setPassword("");
              setNeeded(false);
            } catch {
              setError("Could not reach the server. Check your connection.");
            } finally {
              setBusy(false);
            }
          }}
        >
          {/* Enter submits, matching every other form in the app. */}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mc-input mt-4"
            placeholder={translateStaticLabel("Two-step password")}
            autoFocus
            disabled={busy}
          />
          <button
            type="submit"
            disabled={busy || !password}
            className="mc-press mt-3 w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-2.5 text-sm font-semibold text-white shadow-md hover:shadow-lg disabled:opacity-50"
          >
            {busy ? localizedUi("Checking…") : localizedUi("Unlock")}
          </button>
        </form>
        <RecoveryForm onRecovered={() => setNeeded(false)} />
      </div>
    </div>
  );
}

/**
 * The way back in when the two-step password is gone, without turning that way
 * back into a support ticket or a server-side override: spend one of the ten
 * codes that were shown when two-step was switched on.
 *
 * It sits next to the unlock form rather than on a settings page because a
 * locked-out person cannot reach settings — every security route answers 423
 * while the session is locked. This route is the deliberate exception, and it is
 * the one that is metered hardest (five tries a window) because it is the door.
 */
function RecoveryForm({ onRecovered }: { onRecovered: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const recover = useRecoverTwoStep();

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-3 w-full text-center text-[13px] text-mist underline-offset-2 hover:text-ink hover:underline"
      >
        <PersianText text={"Lost your two-step password? Use a recovery code"} />
      </button>
    );
  }

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          await recover.mutateAsync({ code, password });
          setCode("");
          setPassword("");
          onRecovered();
        } catch (err) {
          const message = err instanceof Error ? err.message : "";
          setError(
            message.toLowerCase().includes("too many")
              ? "Too many attempts. Wait a few minutes and try a different code."
              : "That code was not accepted. Each code works once."
          );
        }
      }}
      className="mt-4 space-y-2 border-t border-line pt-3"
    >
      <p className="text-[12px] leading-snug text-mist">
        <PersianText text={"Spend one recovery code to choose a new two-step password. Your other devices are signed out, and the reset appears in your security history."} />
      </p>
      <input
        value={code}
        onChange={(e) => setCode(e.target.value)}
        className="mc-input"
        placeholder={translateStaticLabel("Recovery code (e.g. XK4P2-9MNBR-7HTDC)")}
        autoComplete="one-time-code"
        spellCheck={false}
      />
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className="mc-input"
        placeholder={translateStaticLabel("New two-step password")}
        autoComplete="new-password"
      />
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <button
        type="submit"
        disabled={recover.isPending || code.trim().length < 10 || password.length < 8}
        className="w-full rounded-xl border border-line py-2 text-sm font-semibold text-ink disabled:opacity-50"
      >
        {recover.isPending ? localizedUi("Checking code…") : localizedUi("Reset my two-step password")}
      </button>
    </form>
  );
}

/** The friendly branded state shown before any chat is opened (desktop). */
function EmptyState({ hasError }: { hasError?: boolean }) {
  // With no chat open this pane is where the mini player docks (top edge, pane
  // width) — otherwise it would span the sidebar too.
  const paneRef = useTopbarHeight("top");
  return (
    <div
      ref={paneRef}
      className="chat-backdrop mesh-bg relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-8 text-center"
    >
      {/* Decorative floating orbs */}
      <div
        className="pointer-events-none absolute -top-24 -end-16 h-72 w-72 rounded-full opacity-30 blur-3xl float-slow"
        style={{ background: "radial-gradient(circle, rgba(16,185,129,0.25), transparent 70%)" }}
      />
      <div
        className="pointer-events-none absolute -bottom-20 -start-20 h-64 w-64 rounded-full opacity-25 blur-3xl float-delayed"
        style={{ background: "radial-gradient(circle, rgba(139,92,246,0.2), transparent 70%)" }}
      />

      {/* Logo */}
      <div className="fade-up relative">
        <div className="flex h-24 w-24 items-center justify-center rounded-[28px] bg-gradient-to-br from-accent to-accent-strong text-white shadow-lg glow-accent-xl pulse-glow">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 1 3 6v6c0 5 3.8 9.3 9 11 5.2-1.7 9-6 9-11V6L12 1z" opacity="0.95" />
          </svg>
        </div>
        {/* Glow ring behind the logo */}
        <div className="absolute inset-0 -z-10 scale-150 rounded-[32px] bg-accent/10 blur-2xl" />
      </div>

      {/* Title */}
      <h2 className="fade-up mt-8 text-3xl font-black tracking-tight text-ink" style={{ animationDelay: "80ms" }}>
        <PersianText text={"Welcome to"} /> <span className="bg-gradient-to-r from-accent to-wordmark-end bg-clip-text text-transparent">MatChat</span>
      </h2>
      <p className="fade-up mt-3 max-w-sm text-[15px] leading-relaxed text-mist" style={{ animationDelay: "160ms" }}>
        <PersianText text={"Better chats. Closer people. Pick a conversation from the sidebar and start messaging."} />
      </p>

      {/* Feature pills */}
      {!hasError && (
        <div className="fade-up mt-10 flex flex-col items-center gap-3" style={{ animationDelay: "240ms" }}>
          <div className="flex items-center gap-2.5 rounded-full border border-line bg-panel/80 px-5 py-2.5 text-sm text-mist backdrop-blur-sm hover-lift">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-online opacity-60" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-online" />
            </span>
            <span>Secret chats are <span className="font-semibold text-ink">end-to-end encrypted</span></span>
          </div>
          <div className="flex items-center gap-6 text-[13px] text-fog">
            <span className="flex items-center gap-1.5">
              <ShieldIcon />
              <span><PersianText text={"Encrypted"} /></span>
            </span>
            <span className="flex items-center gap-1.5">
              <ZapIcon />
              <span><PersianText text={"Real-time"} /></span>
            </span>
            <span className="flex items-center gap-1.5">
              <GlobeIcon />
              <span><PersianText text={"Multi-device"} /></span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function ShieldIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function ZapIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}
