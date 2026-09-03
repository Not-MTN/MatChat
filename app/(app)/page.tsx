"use client";
import React, { useCallback, useEffect, useState } from "react";
import { Sidebar } from "@/components/chat/Sidebar";
import { ChatList } from "@/components/chat/ChatList";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { NewChatModal } from "@/components/chat/NewChatModal";
import { useSession } from "@/lib/auth-client";
import type { ChatSummary } from "@/lib/chat-format";

export default function ChatApp() {
  const { data: session } = useSession();
  const currentUserId = session?.user?.id;

  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadChats = useCallback(async () => {
    try {
      const res = await fetch("/api/chats");
      if (!res.ok) {
        setLoadError(res.status === 401 ? "Please sign in again" : "Couldn't load conversations");
        return;
      }
      setChats(await res.json());
      setLoadError(null);
    } catch {
      setLoadError("Couldn't load conversations");
    }
  }, []);

  // The fetch is started inside the effect and every setState happens after an
  // await, which is what React 19's react-hooks/set-state-in-effect rule wants.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/chats");
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(res.status === 401 ? "Please sign in again" : "Couldn't load conversations");
          return;
        }
        setChats(await res.json());
      } catch {
        if (!cancelled) setLoadError("Couldn't load conversations");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleChatCreated = (chatId: string) => {
    setActiveChatId(chatId);
    loadChats();
  };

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
          {loadError && (
            <div className="p-4 text-sm text-red-400">
              {loadError}
              <button onClick={loadChats} className="ml-2 underline">
                Retry
              </button>
            </div>
          )}
          <ChatList chats={chats} activeId={activeChatId ?? undefined} onSelect={setActiveChatId} />
        </div>
      </div>

      <div
        className={`flex-1 min-w-0 flex-col ${activeChatId ? "flex" : "hidden md:flex"}`}
      >
        {activeChatId ? (
          <ChatWindow
            chatId={activeChatId}
            chat={activeChat}
            currentUserId={currentUserId}
            onBack={() => setActiveChatId(null)}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground">
            Select or create a chat
          </div>
        )}
      </div>

      {showNew && <NewChatModal onClose={() => setShowNew(false)} onChatCreated={handleChatCreated} />}
    </>
  );
}
