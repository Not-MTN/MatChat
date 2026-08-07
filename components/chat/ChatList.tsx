"use client";
import React from "react";

interface Chat {
  id: string;
  name?: string | null;
  lastMessageAt?: string | null;
}

export function ChatList({ chats, activeId, onSelect }: { 
  chats: Chat[]; 
  activeId?: string; 
  onSelect: (id: string) => void;
}) {
  if (chats.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">No conversations yet</div>;
  }
  return (
    <div>
      {chats.map(c => (
        <button
          key={c.id}
          onClick={() => onSelect(c.id)}
          className={`w-full text-left px-4 py-3 hover:bg-white/5 border-l-2 ${activeId === c.id ? 'border-blue-500 bg-white/5' : 'border-transparent'}`}
        >
          <div className="font-medium truncate">{c.name || "Direct chat"}</div>
          <div className="text-xs text-muted-foreground">{c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleDateString() : ""}</div>
        </button>
      ))}
    </div>
  );
}
