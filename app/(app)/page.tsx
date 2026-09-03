"use client";
import React, { useState } from "react";
import { Sidebar } from "@/components/chat/Sidebar";
import { ChatList } from "@/components/chat/ChatList";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { NewChatModal } from "@/components/chat/NewChatModal";
import { useChats } from "@/lib/chat-queries";
import { useCurrentUserId } from "@/lib/current-user";

export default function ChatApp() {
  // Provided by app/(app)/layout.tsx from the already-validated server session,
  // so no extra client round trip to find out who is signed in.
  const currentUserId = useCurrentUserId();

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);

  // Polled on an interval by React Query, so a new conversation started by
  // someone else appears here without a reload.
  const { data: chats = [], isLoading, isError, error, refetch } = useChats();

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  return (
    <>
      <Sidebar onNewChat={() => setShowNew(true)} />

      <div
        className={`w-full md:w-80 border-r border-white/10 bg-[#0f0f0f] flex-col ${
          activeChatId ? "hidden md:flex" : "flex"
        }`}
      >
        <div className="p-4 border-b border-white/10 flex items-center justify-between">
          <div className="font-semibold">Chats</div>
          <button
            onClick={() => setShowNew(true)}
            className="text-xs px-3 py-1 bg-white/10 rounded-full hover:bg-white/20"
          >
            + New
          </button>
        </div>

        <div className="flex-1 overflow-auto">
          {isError && (
            <div className="p-4 text-sm text-red-400">
              {(error as Error)?.message ?? "Couldn't load conversations"}
              <button onClick={() => refetch()} className="ml-2 underline">
                Retry
              </button>
            </div>
          )}

          {isLoading ? (
            <div className="p-4 text-sm text-muted-foreground">Loading conversations…</div>
          ) : (
            <ChatList
              chats={chats}
              activeId={activeChatId ?? undefined}
              onSelect={setActiveChatId}
            />
          )}
        </div>
      </div>

      <div className={`flex-1 min-w-0 flex-col ${activeChatId ? "flex" : "hidden md:flex"}`}>
        {activeChatId ? (
          <ChatWindow
            chatId={activeChatId}
            chat={activeChat}
            currentUserId={currentUserId ?? undefined}
            onBack={() => setActiveChatId(null)}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground">
            Select or create a chat
          </div>
        )}
      </div>

      {showNew && (
        <NewChatModal
          onClose={() => setShowNew(false)}
          onChatCreated={(chatId) => {
            setActiveChatId(chatId);
            setShowNew(false);
          }}
        />
      )}
    </>
  );
}
