"use client";
import React, { useState } from "react";
import { initials, userLabel } from "@/lib/chat-format";
import { useCreateChat, useSearchUsers } from "@/lib/chat-queries";
import { MIN_SEARCH_QUERY } from "@/lib/constants";

/**
 * Find someone and open (or reuse) a direct chat with them.
 *
 * Search is debounced and race-free via useSearchUsers: each distinct term is its
 * own query key, so React Query discards out-of-order responses and keeps the
 * previous results on screen while the next one loads. The previous hand-rolled
 * version fired a request per keystroke with no cancellation, so a slow earlier
 * response could overwrite the results of a later one.
 */
export function NewChatModal({
  onClose,
  onChatCreated,
}: {
  onClose: () => void;
  onChatCreated: (chatId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim();
  const tooShort = term.length > 0 && term.length < MIN_SEARCH_QUERY;

  const search = useSearchUsers(query);
  const createChat = useCreateChat();

  const results = search.data ?? [];
  const startingUserId = createChat.isPending ? (createChat.variables ?? null) : null;

  const startChat = (userId: string) => {
    if (createChat.isPending) return;
    createChat.mutate(userId, {
      onSuccess: (chat) => onChatCreated(chat.id),
    });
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
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search by username or name (${MIN_SEARCH_QUERY}+ characters)...`}
          autoFocus
          className="w-full bg-zinc-900 border border-white/10 rounded-xl px-3 py-2 mb-3"
        />

        {createChat.isError && (
          <div className="text-sm text-red-400 mb-2">
            {(createChat.error as Error)?.message ?? "Couldn't start the chat"}
          </div>
        )}
        {search.isError && (
          <div className="text-sm text-red-400 mb-2">
            {(search.error as Error)?.message ?? "Search failed"}
          </div>
        )}
        {tooShort && (
          <div className="text-sm text-muted-foreground mb-2">Keep typing…</div>
        )}

        <div className="max-h-64 overflow-auto">
          {search.isFetching && !tooShort && (
            <div className="text-sm p-2 text-muted-foreground">Searching…</div>
          )}

          {results.map((u) => (
            <button
              key={u.id}
              onClick={() => startChat(u.id)}
              disabled={createChat.isPending}
              className="w-full flex items-center gap-3 p-2 hover:bg-white/5 rounded-xl text-left disabled:opacity-50"
            >
              <div className="w-8 h-8 rounded-full bg-zinc-700 flex-shrink-0 flex items-center justify-center text-xs">
                {initials(userLabel(u))}
              </div>
              <div className="min-w-0">
                <div className="font-medium truncate">
                  {userLabel(u)}
                  {startingUserId === u.id && (
                    <span className="ml-2 text-xs text-muted-foreground">…</span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground truncate">@{u.username}</div>
              </div>
            </button>
          ))}

          {!search.isFetching &&
            !tooShort &&
            term.length >= MIN_SEARCH_QUERY &&
            results.length === 0 &&
            !search.isError && (
              <div className="text-sm text-muted-foreground p-2">No users found</div>
            )}
        </div>
      </div>
    </div>
  );
}
