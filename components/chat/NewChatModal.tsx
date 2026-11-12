"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { useSearchUsers, useCreateChat } from "@/lib/chat-queries";
import { MIN_SEARCH_QUERY } from "@/lib/constants";
import { userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Find someone and open (or reuse) a direct chat with them. Results show the
 * person's avatar, name and bio so you can tell who you're messaging.
 */
export function NewChatModal({
  open,
  onClose,
  onChatCreated,
}: {
  open: boolean;
  onClose: () => void;
  onChatCreated: (chatId: string) => void;
}) {
  const translateStaticLabel = usePersianText();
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
      onSuccess: (chat) => {
        onClose();
        onChatCreated(chat.id);
      },
    });
  };

  return (
    <Modal open={open} onClose={onClose}>
      <div className="flex flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center gap-2 border-b border-line/60 px-4 py-3">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-accent">
            <circle cx="11" cy="11" r="7" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="auto" placeholder={translateStaticLabel("Search people by name or @username")}
            autoFocus
            aria-label={translateStaticLabel("Search people")}
            className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog"
          />
          <button onClick={onClose} aria-label={translateStaticLabel("Close")} className="text-fog transition-colors hover:text-ink">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="flex min-h-[160px] flex-1 flex-col overflow-y-auto p-2">
          {tooShort && (
            <p className="px-3 py-4 text-sm text-fog"><PersianText text={"Keep typing —"} /> {MIN_SEARCH_QUERY}<PersianText text={"+ characters…"} /></p>
          )}

          {search.isError && (
            <p className="px-3 py-4 text-sm text-danger">
              {(search.error as Error)?.message ?? "Search failed"}
            </p>
          )}

          {!tooShort && !search.isError && (
            <>
              {results.length === 0 ? (
                term.length >= MIN_SEARCH_QUERY && !search.isFetching ? (
                  <div className="px-3 py-10 text-center text-sm text-fog">
                    <PersianText text={"Nobody found for “"} />{term}”.
                  </div>
                ) : term.length === 0 ? (
                  <div className="px-3 py-8 text-center text-sm text-fog">
                    <PersianText text={"Search for someone to start chatting. You can use their name or @username."} />
                  </div>
                ) : (
                  <div className="px-3 py-4 text-sm text-fog"><PersianText text={"Searching…"} /></div>
                )
              ) : (
                results.map((u) => (
                  <button
                    key={u.id}
                    onClick={() => startChat(u.id)}
                    disabled={createChat.isPending}
                    className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition-colors hover:bg-hover-2 disabled:opacity-60"
                  >
                    <Avatar label={userLabel(u)} src={u.image} size={46} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[15px] font-semibold text-ink">
                          {userLabel(u)}
                        </span>
                        {startingUserId === u.id && <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />}
                      </span>
                      <span className="block truncate text-[13px] text-mist">
                        @{u.username}
                        {u.bio ? <span className="text-fog"> · {u.bio}</span> : null}
                      </span>
                    </span>
                    <span className="rounded-full bg-accent/15 p-1.5 text-accent transition-transform group-hover:scale-110">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" /></svg>
                    </span>
                  </button>
                ))
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
