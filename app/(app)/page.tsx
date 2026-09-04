"use client";
import React, { useState } from "react";
import { ChatListSidebar } from "@/components/chat/ChatListSidebar";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { NewChatModal } from "@/components/chat/NewChatModal";
import { MenuDrawer } from "@/components/chat/MenuDrawer";
import { EditProfileModal } from "@/components/profile/EditProfileModal";
import { ContactProfileModal } from "@/components/profile/ContactProfileModal";
import { useChatFlags, useChats } from "@/lib/chat-queries";
import { useCurrentUserId } from "@/lib/current-user";

export default function ChatApp() {
  // Provided by app/(app)/layout.tsx from the already-validated server session.
  const currentUserId = useCurrentUserId();

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editProfile, setEditProfile] = useState(false);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);

  const { data: chats = [], isLoading, isError, error, refetch } = useChats();
  const chatFlags = useChatFlags();

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  // Responsive: on phones the list is replaced by the thread once one is open.
  const showList = !activeChatId;

  return (
    <>
      <div
        className={`${
          showList ? "flex w-full " : "hidden "
        }md:flex md:w-[340px] h-full shrink-0 flex-col border-r border-line bg-panel`}
      >
        <ChatListSidebar
          chats={chats}
          activeId={activeChatId ?? undefined}
          currentUserId={currentUserId ?? undefined}
          onSelect={setActiveChatId}
          onOpen={(c) => c.peer && setProfileUserId(c.peer.id)}
          onNewChat={() => setShowNew(true)}
          onMenu={() => setMenuOpen(true)}
          onMyProfile={() => setEditProfile(true)}
          onTogglePin={(c) => chatFlags.mutate({ chatId: c.id, isPinned: !c.isPinned })}
          onToggleMute={(c) => chatFlags.mutate({ chatId: c.id, isMuted: !c.isMuted })}
          loading={isLoading}
        />
      </div>

      <div
        className={`${
          activeChatId ? "flex " : "hidden "
        }md:flex h-full min-w-0 flex-1 flex-col`}
      >
        {isError && !activeChat && (
          <div className="m-4 flex items-center gap-3 rounded-xl bg-danger/10 p-3 text-sm text-danger">
            <span className="flex-1">{(error as Error)?.message ?? "Couldn't load conversations"}</span>
            <button onClick={() => refetch()} className="font-semibold underline">
              Retry
            </button>
          </div>
        )}

        {activeChatId && activeChat ? (
          <ChatWindow
            /* Remounting per conversation resets reply/edit/scroll state
               naturally, instead of clearing it from an effect. */
            key={activeChat.id}
            chatId={activeChat.id}
            chat={activeChat}
            currentUserId={currentUserId ?? undefined}
            onBack={() => setActiveChatId(null)}
            onOpenProfile={() => {
              if (activeChat.peer) setProfileUserId(activeChat.peer.id);
              else setEditProfile(true);
            }}
          />
        ) : !activeChatId ? (
          <EmptyState hasError={isError} />
        ) : null}
      </div>

      {/* Overlays */}
      <NewChatModal
        open={showNew}
        onClose={() => setShowNew(false)}
        onChatCreated={(id) => {
          setActiveChatId(id);
          setShowNew(false);
        }}
      />

      <MenuDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onNewChat={() => setShowNew(true)}
        onEditProfile={() => setEditProfile(true)}
      />

      <EditProfileModal open={editProfile} onClose={() => setEditProfile(false)} />

      <ContactProfileModal
        open={!!profileUserId}
        onClose={() => setProfileUserId(null)}
        userId={profileUserId}
      />
    </>
  );
}

/** The friendly branded state shown before any chat is opened (desktop). */
function EmptyState({ hasError }: { hasError?: boolean }) {
  return (
    <div className="welcome chat-backdrop">
      <div className="welcome-mark">
        <svg width="38" height="38" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M12 1.8 3.6 5.9v5.6c0 4.9 3.6 9 8.4 10.7 4.8-1.7 8.4-5.8 8.4-10.7V5.9L12 1.8Z" />
        </svg>
      </div>
      <h2 className="welcome-title">Welcome to MatChat</h2>
      <p className="welcome-text">
        Pick a conversation on the left to keep messaging, or tap the pencil to start a new one.
      </p>

      {!hasError && (
        <div className="welcome-pill">
          <span className="welcome-dot" />
          Private messaging between your accounts
        </div>
      )}
    </div>
  );
}
