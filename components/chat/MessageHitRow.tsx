"use client";
import React from "react";
import type { MessageSearchHit } from "@/lib/chat-queries";
import { formatWhen } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import { OfficialMark } from "@/components/ui/VerifiedTick";

/**
 * One message-search result.
 *
 * Shared by the two places a search can happen — the global box in the sidebar
 * and the per-chat box in the thread header — so a result looks and reads the
 * same whichever way you found it. That sameness is the point: the row is not a
 * summary you then have to go and locate, it is the message, and tapping it puts
 * you on that message.
 *
 * `showChat` hides the chat title in the in-chat list, where every row is from
 * the same conversation and repeating its name forty times is noise; the sender
 * stays, because in a group that is the part you are scanning for.
 */
export function MessageHitRow({
  hit,
  term,
  onOpen,
  showChat = true,
}: {
  hit: MessageSearchHit;
  /** The search term, bolded inside the match so the reason is visible. */
  term: string;
  onOpen: () => void;
  showChat?: boolean;
}) {
  const { openPopout } = useProfileCard();
  const title =
    hit.chatName || hit.peerDisplayName || (hit.peerUsername ? `@${hit.peerUsername}` : "Chat");
  const who = hit.isMine ? "You" : hit.senderName || hit.senderUsername || "Someone";

  return (
    <div className="flex w-full items-start gap-1 rounded-xl transition-colors hover:bg-hover active:bg-hover-2">
      {/*
        The avatar opens the person (4.34) while the rest of the row opens the
        message. Nested buttons are invalid HTML and a tap on one control cannot
        mean two things, so the row is a div and the two targets are siblings —
        the whole of the remaining width still opens the hit.
      */}
      <button
        type="button"
        onClick={(e) => openPopout(hit.senderId, e.currentTarget)}
        disabled={!hit.senderId}
        aria-label={`Open ${who}'s profile`}
        className="shrink-0 rounded-full p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 disabled:cursor-default"
      >
        <Avatar label={title} src={hit.peerImage} size={40} />
      </button>
      <button
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-2 py-2 pe-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      >
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <span className="min-w-0 truncate text-[14px] font-semibold text-ink">
              {showChat ? title : who}
            </span>
            {/* Keyed on the sender, because a search hit is about who said it. The
                viewer's own hits are skipped: your own name does not need a badge
                to be believed, and it would be noise on every result you filed. */}
            {!hit.isMine ? <OfficialMark id={hit.senderId} size={12} /> : null}
          </span>
          <span className="shrink-0 text-[11px] text-fog">{formatWhen(hit.createdAt)}</span>
        </span>
        <span className="block truncate text-[13px] text-mist">
          {showChat ? <span className="text-fog">{who}: </span> : null}
          <Highlight text={hit.content} term={term} />
        </span>
      </span>
      </button>
    </div>
  );
}

/** Bolds every case-insensitive occurrence of `term` inside `text`. */
export function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;

  for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, cursor)) {
    if (at > cursor) parts.push(text.slice(cursor, at));
    parts.push(
      <mark key={at} className="bg-transparent font-semibold text-accent">
        {text.slice(at, at + term.length)}
      </mark>
    );
    cursor = at + term.length;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}
