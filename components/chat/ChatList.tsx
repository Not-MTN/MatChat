"use client";
import React from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, presenceLabel, previewText } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";

/**
 * Conversation list — one row per chat: avatar with a presence dot, the
 * contact's name, a one-line preview of the newest message, and the relative
 * time on the right.
 *
 * The preview replaces the presence line that used to sit here; presence now
 * lives on the avatar dot and in the chat header, which is where people look
 * for it, freeing the row to answer the question a chat list is actually for —
 * "what was the last thing said?"
 */
export function ChatList({
  chats,
  activeId,
  currentUserId,
  onSelect,
  onOpen,
  onTogglePin,
  onToggleMute,
}: {
  chats: ChatSummary[];
  activeId?: string;
  currentUserId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  onTogglePin?: (chat: ChatSummary) => void;
  onToggleMute?: (chat: ChatSummary) => void;
}) {
  if (chats.length === 0) {
    return (
      <div className="chatlist-empty">
        <div className="chatlist-empty-icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        </div>
        <p className="chatlist-empty-title">No conversations yet</p>
        <p className="chatlist-empty-hint">Tap the pencil above to message someone.</p>
      </div>
    );
  }

  return (
    <div className="chatlist">
      {chats.map((c) => {
        const title = chatTitle(c);
        const presence = c.peer ? presenceLabel(c.peer) : { text: "", online: false };
        const preview = previewText(c, currentUserId);
        const active = activeId === c.id;
        // The badge is suppressed while the chat is open: you are reading it.
        const unread = active ? 0 : c.unreadCount;

        return (
          <button
            key={c.id}
            onClick={() => onSelect(c.id)}
            onDoubleClick={() => onOpen(c)}
            className={`chatlist-row ${active ? "is-active" : ""} ${
              unread > 0 ? "has-unread" : ""
            }`}
            aria-current={active ? "true" : undefined}
            aria-label={unread > 0 ? `${title}, ${unread} unread` : title}
          >
            <span className="chatlist-avatar">
              <Avatar label={title} src={c.peer?.image} size={50} online={c.peer?.isOnline} />
            </span>

            <span className="chatlist-body">
              <span className="chatlist-line">
                <span className="chatlist-name">{title}</span>
                <span className={`chatlist-time ${presence.online ? "is-online" : ""}`}>
                  {formatWhen(c.lastMessageAt ?? c.createdAt)}
                </span>
              </span>

              <span className="chatlist-line">
                <span className={`chatlist-preview ${c.lastMessage ? "" : "is-faded"}`}>
                  {preview}
                </span>
                <span className="chatlist-badges">
                  {c.isMuted && (
                    <span
                      title="Muted"
                      className="chatlist-badge"
                      role={onToggleMute ? "button" : undefined}
                      onClick={(e) => {
                        if (!onToggleMute) return;
                        e.stopPropagation();
                        onToggleMute(c);
                      }}
                    >
                      <BellOffIcon />
                    </span>
                  )}
                  {c.isPinned && (
                    <span
                      title="Pinned"
                      className="chatlist-badge"
                      role={onTogglePin ? "button" : undefined}
                      onClick={(e) => {
                        if (!onTogglePin) return;
                        e.stopPropagation();
                        onTogglePin(c);
                      }}
                    >
                      <PinIcon />
                    </span>
                  )}
                  {unread > 0 && (
                    <span className={`chatlist-unread ${c.isMuted ? "is-muted" : ""}`}>
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function BellOffIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8.7 3.5A6 6 0 0 1 18 8c0 2.4.4 4.2.9 5.5M17.5 17.5H3s3-2 3-9c0-.5.06-1 .17-1.45" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0M2 2l20 20" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
    </svg>
  );
}
