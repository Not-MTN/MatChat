"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MessageSearchHit } from "@/lib/chat-queries";
import { useSearchMessages, useSecretSearchHits } from "@/lib/chat-queries";
import { MIN_SEARCH_QUERY } from "@/lib/constants";
import { MessageHitRow } from "./MessageHitRow";
import { MediaLibrary } from "./MediaLibrary";
import { IconButton } from "@/components/ui/IconButton";

/**
 * Search inside the chat you are looking at.
 *
 * The sidebar box has always searched everything you can see; this is the other
 * half people reach for — "what did we say about the deposit", in this
 * conversation, without wading through the other forty. It is a separate control
 * rather than the same box narrowed, because the two questions are asked from
 * different places and answering one should not quietly mean the other.
 *
 * Same endpoint, one extra parameter: `chatId` narrows the server-side search
 * (see lib/queries.ts searchMessages). It cannot widen it — the membership join
 * that decides what you may read is still the thing doing the work — so this is
 * a view over the same authorization, not a second one.
 *
 * A result is the message, not a pointer to its chat: tapping one calls onJump,
 * which scrolls the thread to that row and flashes it (see jumpToMessage in
 * ChatWindow). That is the whole reason the panel exists, so it is the one
 * behaviour it must not get wrong.
 */
/**
 * The open/closed state of the panel, kept out of ChatWindow (line budget) and
 * next to the thing it controls.
 */
export function useChatSearchPanel() {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);

  /*
   * Two ways in that are not a button: Ctrl/⌘F, and the command palette's
   * "search" lever. Both live here because a search only means something
   * inside a conversation — the hook is mounted with the thread, so the
   * listener exists exactly while there is a thread to search.
   */
  useEffect(() => {
    const openSearch = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      openSearch();
    };
    window.addEventListener("matchat:focus-search", openSearch);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("matchat:focus-search", openSearch);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return { open, toggle, close };
}

export function ChatSearchPanel({
  chatId,
  secret,
  direct = false,
  onJump,
  onClose,
}: {
  chatId: string;
  /** A secret chat's text is on this device only, so its search is too. */
  secret: boolean;
  direct?: boolean;
  onJump: (messageId: string) => void;
  onClose: () => void;
}) {
  const translateStaticLabel = usePersianText();
  const [term, setTerm] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // The box is the point of the panel; it takes focus on open so typing is the
  // next thing that happens rather than a click.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Escape closes without reaching for the button; the thread behind keeps its
  // own shortcuts, so the panel stops the key rather than swallowing it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const q = term.trim();
  const active = !secret && q.length >= MIN_SEARCH_QUERY;
  const { data: hits, isFetching } = useSearchMessages(active ? q : "", {
    ...(active ? { chatId } : {}),
  });

  /*
   * A secret chat's messages are ciphertext on the server, so the only place
   * they can be searched is this device's own index — the same index the global
   * box reads, filtered to the open conversation. Without this the panel would
   * answer "no results" in the one kind of chat where a user least expects a
   * feature to be quietly missing.
   */
  const secretHits = useSecretSearchHits(secret ? q : "");
  const rows: MessageSearchHit[] = useMemo(() => {
    const serverHits = active && Array.isArray(hits) ? hits : [];
    if (!secret) return serverHits;
    return secretHits
      .filter((h) => h.chatId === chatId)
      .map((h) => ({
        id: h.messageId,
        chatId: h.chatId,
        chatName: null,
        chatType: "secret",
        peerUsername: null,
        peerDisplayName: null,
        peerImage: null,
        content: h.text,
        createdAt: h.createdAt,
        senderId: h.senderId,
        senderName: h.senderName,
        senderUsername: null,
        isMine: false,
      }));
  }, [active, hits, secret, secretHits, chatId]);

  return (
    <div
      className="z-10 flex max-h-[60%] shrink-0 flex-col border-b border-line/60 bg-panel/80 backdrop-blur-sm"
      role="search"
      aria-label={translateStaticLabel("Search in this chat")}
    >
      <div className="flex items-center gap-1 px-2 py-1.5">
        <IconButton label="Close search" onClick={onClose}>
          <BackChevron />
        </IconButton>
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl bg-panel-2 px-3 py-2 transition-shadow focus-within:ring-2 focus-within:ring-accent/40 focus-within:shadow-sm">
          <SearchGlyph className="h-4 w-4 shrink-0 text-fog" />
          <input
            ref={inputRef}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            dir="auto" placeholder={translateStaticLabel("Search in this chat")}
            aria-label={translateStaticLabel("Search in this chat")}
            className="w-full bg-transparent text-[14px] text-ink placeholder:text-fog"
          />
          {term && (
            <button onClick={() => setTerm("")} aria-label={translateStaticLabel("Clear search")} className="text-fog hover:text-ink">
              <XGlyph />
            </button>
          )}
        </label>
      </div>

      {!secret && <div className="flex gap-2 px-3 pb-2">
        <button type="button" className="min-h-11 text-sm text-accent" onClick={() => setLibraryOpen((v) => !v)}>{translateStaticLabel(libraryOpen ? "Search messages" : "Media & links")}</button>
        {direct && <button type="button" className="min-h-11 text-sm text-accent" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent("matchat:open-activity", { detail: { chatId } })); }}>{translateStaticLabel("Call history")}</button>}
      </div>}
      {libraryOpen && !secret ? <MediaLibrary chatId={chatId} onJump={(id) => { onJump(id); onClose(); }} /> : (
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {!q ? (
          <p className="px-3 py-3 text-[12px] text-fog">
            <PersianText text={"Find a message in this conversation. Tapping a result jumps to it."} />
          </p>
        ) : q.length < MIN_SEARCH_QUERY ? (
          <p className="px-3 py-3 text-[12px] text-fog">
            <PersianText text={"Keep typing —"} /> {MIN_SEARCH_QUERY} characters start a search.
          </p>
        ) : rows.length === 0 ? (
          <p className="px-3 py-3 text-center text-[13px] text-fog">
            {isFetching ? "Searching…" : `Nothing in this chat matches “${q}”.`}
          </p>
        ) : (
          <ul>
            {rows.map((hit) => (
              <li key={hit.id}>
                <MessageHitRow
                  hit={hit}
                  term={q.toLowerCase()}
                  showChat={false}
                  onOpen={() => {
                    onJump(hit.id);
                    onClose();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      )}
    </div>
  );
}

function SearchGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function BackChevron() {
  return (
    <svg className="rtl-mirror" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function XGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
