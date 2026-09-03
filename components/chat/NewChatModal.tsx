"use client";
import React, { useEffect, useRef, useState } from "react";
import type { UserSummary } from "@/lib/chat-format";
import { initials, userLabel } from "@/lib/chat-format";

/**
 * Find someone and open (or reuse) a direct chat with them.
 *
 * Search is debounced and race-guarded: the previous version fired a request per
 * keystroke with no cancellation, so a slow earlier response could overwrite the
 * results of a later one.
 */
export function NewChatModal({
  onClose,
  onChatCreated,
}: {
  onClose: () => void;
  onChatCreated: (chatId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<UserSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const term = query.trim();
    // Short queries are cleared in the change handler below, so the effect can
    // stay free of synchronous setState (react-hooks/set-state-in-effect).
    if (term.length < 2) return;

    const id = ++requestId.current;

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(term)}`);
        if (id !== requestId.current) return; // a newer search superseded this one
        if (!res.ok) {
          setError("Search failed");
          setSearching(false);
          return;
        }
        setResults(await res.json());
        setError(null);
      } catch {
        if (id === requestId.current) setError("Search failed");
      } finally {
        if (id === requestId.current) setSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query]);

  // `searching` is raised here (an event handler) rather than in the effect, so
  // the effect body contains no synchronous setState at all.
  const handleQueryChange = (value: string) => {
    setQuery(value);
    if (value.trim().length < 2) {
      setResults([]);
      setSearching(false);
      setError(null);
    } else {
      setSearching(true);
    }
  };

  const startChat = async (userId: string) => {
    if (starting) return;
    setStarting(userId);
    setError(null);
    try {
      const res = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.id) {
        setError(body?.error ?? "Couldn't start the chat");
        return;
      }
      onChatCreated(body.id);
      onClose();
    } catch {
      setError("Couldn't start the chat");
    } finally {
      setStarting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="bg-[#121212] rounded-2xl w-full max-w-md p-4"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="New chat"
      >
        <div className="flex justify-between mb-3">
          <div className="font-semibold">New Chat</div>
          <button onClick={onClose} className="text-muted-foreground" aria-label="Close">
            ×
          </button>
        </div>

        <input
          value={query}
          onChange={(e) => handleQueryChange(e.target.value)}
          placeholder="Search by username or name..."
          autoFocus
          className="w-full bg-zinc-900 border border-white/10 rounded-xl px-3 py-2 mb-3"
        />

        {error && <div className="text-sm text-red-400 mb-2">{error}</div>}

        <div className="max-h-64 overflow-auto">
          {searching && <div className="text-sm p-2 text-muted-foreground">Searching…</div>}

          {results.map((u) => (
            <button
              key={u.id}
              onClick={() => startChat(u.id)}
              disabled={starting !== null}
              className="w-full flex items-center gap-3 p-2 hover:bg-white/5 rounded-xl text-left disabled:opacity-50"
            >
              <div className="w-8 h-8 rounded-full bg-zinc-700 flex-shrink-0 flex items-center justify-center text-xs">
                {initials(userLabel(u))}
              </div>
              <div className="min-w-0">
                <div className="font-medium truncate">
                  {userLabel(u)}
                  {starting === u.id && <span className="ml-2 text-xs text-muted-foreground">…</span>}
                </div>
                <div className="text-xs text-muted-foreground truncate">@{u.username}</div>
              </div>
            </button>
          ))}

          {!searching && query.trim().length > 1 && results.length === 0 && !error && (
            <div className="text-sm text-muted-foreground p-2">No users found</div>
          )}
        </div>
      </div>
    </div>
  );
}
