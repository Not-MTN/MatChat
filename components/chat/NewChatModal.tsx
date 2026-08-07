"use client";
import React, { useState } from "react";

interface User {
  id: string;
  username: string;
  name?: string | null;
  image?: string | null;
}

export function NewChatModal({ onClose, onChatCreated }: { onClose: () => void; onChatCreated: (chatId: string) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);

  const search = async (q: string) => {
    if (q.length < 2) return setResults([]);
    setLoading(true);
    const res = await fetch(`/api/users/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    setResults(data);
    setLoading(false);
  };

  const startChat = async (userId: string) => {
    const res = await fetch("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    const chat = await res.json();
    if (chat.id) {
      onChatCreated(chat.id);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-[#121212] rounded-2xl w-full max-w-md p-4" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between mb-3">
          <div className="font-semibold">New Chat</div>
          <button onClick={onClose} className="text-muted-foreground">×</button>
        </div>
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); search(e.target.value); }}
          placeholder="Search by username or name..."
          className="w-full bg-zinc-900 border border-white/10 rounded-xl px-3 py-2 mb-3"
        />
        <div className="max-h-64 overflow-auto">
          {loading && <div className="text-sm p-2 text-muted-foreground">Searching...</div>}
          {results.map(u => (
            <button
              key={u.id}
              onClick={() => startChat(u.id)}
              className="w-full flex items-center gap-3 p-2 hover:bg-white/5 rounded-xl text-left"
            >
              <div className="w-8 h-8 rounded-full bg-zinc-700 flex-shrink-0" />
              <div>
                <div className="font-medium">{u.name || u.username}</div>
                <div className="text-xs text-muted-foreground">@{u.username}</div>
              </div>
            </button>
          ))}
          {!loading && query.length > 1 && results.length === 0 && (
            <div className="text-sm text-muted-foreground p-2">No users found</div>
          )}
        </div>
      </div>
    </div>
  );
}
