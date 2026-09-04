"use client";
import React from "react";

export function Sidebar({ onNewChat }: { onNewChat: () => void }) {
  return (
    // Hidden below md: on small screens the chat-list column (mobile) and the
    // open ChatWindow (with its back button) each need the full viewport width;
    // a permanently-visible 18rem brand column squeezed the message pane to
    // ~60px on phones.
    <div className="hidden md:flex w-72 shrink-0 border-r border-white/10 bg-[#0f0f0f] flex-col h-full">
      <div className="p-4 border-b border-white/10 flex items-center justify-between">
        <div className="font-semibold">MatChat</div>
        <button 
          onClick={onNewChat}
          className="text-xs px-3 py-1 rounded-full bg-white/10 hover:bg-white/20"
        >
          + New
        </button>
      </div>
      <div className="p-3 text-xs text-muted-foreground">Your conversations</div>
      {/* ChatList will be rendered by parent */}
    </div>
  );
}
