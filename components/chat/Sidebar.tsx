"use client";
import React from "react";

export function Sidebar({ onNewChat }: { onNewChat: () => void }) {
  return (
    <div className="w-72 border-r border-white/10 bg-[#0f0f0f] flex flex-col h-full">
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
