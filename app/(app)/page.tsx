"use client";
import React, { useState, useEffect } from "react";
import { Sidebar } from "@/components/chat/Sidebar";
import { ChatList } from "@/components/chat/ChatList";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { NewChatModal } from "@/components/chat/NewChatModal";

interface Chat {
  id: string;
  name?: string | null;
  lastMessageAt?: string | null;
}

export default function ChatApp() {
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);

  const loadChats = async () => {
    const res = await fetch("/api/chats");
    if (res.ok) setChats(await res.json());
  };

  useEffect(() => { loadChats(); }, []);

  const handleChatCreated = (chatId: string) => {
    setActiveChatId(chatId);
    loadChats();
  };

  return (
    <>
      <Sidebar onNewChat={() => setShowNew(true)} />
      
      <div className="w-80 border-r border-white/10 bg-[#0f0f0f] flex flex-col">
        <div className="p-4 border-b border-white/10 flex items-center justify-between">
          <div className="font-semibold">Chats</div>
          <button onClick={() => setShowNew(true)} className="text-xs px-3 py-1 bg-white/10 rounded-full">+ New</button>
        </div>
        <div className="flex-1 overflow-auto">
          <ChatList chats={chats} activeId={activeChatId || undefined} onSelect={setActiveChatId} />
        </div>
      </div>

      <div className="flex-1 min-w-0 flex flex-col">
        {activeChatId ? (
          <ChatWindow chatId={activeChatId} onBack={() => setActiveChatId(null)} />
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
