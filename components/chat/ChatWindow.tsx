"use client";
import React, { useState, useEffect } from "react";

interface Message {
  id: string;
  content: string;
  senderId: string;
  createdAt: string;
}

export function ChatWindow({ chatId, onBack }: { chatId: string; onBack?: () => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const res = await fetch(`/api/messages?chatId=${chatId}`);
    if (res.ok) {
      setMessages(await res.json());
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [chatId]);

  const send = async () => {
    if (!input.trim()) return;
    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, content: input }),
    });
    if (res.ok) {
      const m = await res.json();
      setMessages(prev => [...prev, m]);
      setInput("");
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="h-14 border-b border-white/10 px-4 flex items-center justify-between">
        <button onClick={onBack} className="md:hidden">←</button>
        <div>Chat</div>
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-2 bg-[#0a0a0a]">
        {loading && <div className="text-muted-foreground">Loading...</div>}
        {messages.map(m => (
          <div key={m.id} className="max-w-[70%] px-3 py-1.5 rounded-2xl bg-[#1f1f1f]">
            {m.content}
          </div>
        ))}
        {messages.length === 0 && !loading && <div className="text-center text-muted-foreground mt-10">No messages yet</div>}
      </div>
      <div className="p-3 border-t border-white/10">
        <div className="flex gap-2">
          <input
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === "Enter" && send()}
            placeholder="Message..."
            className="flex-1 bg-[#1f1f1f] border border-white/10 rounded-3xl px-4 py-2"
          />
          <button onClick={send} className="px-5 bg-blue-600 rounded-2xl">Send</button>
        </div>
      </div>
    </div>
  );
}
