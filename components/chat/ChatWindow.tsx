"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { chatTitle, lastSeenText } from "@/lib/chat-format";
import {
  useChatFlags,
  useDeleteMessage,
  useEditMessage,
  useMessages,
  useReactions,
  useSendMessage,
  useToggleReaction,
} from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";
import { Composer } from "@/components/chat/Composer";
import { MessageThread } from "@/components/chat/MessageThread";

/** Distance from the bottom (px) still considered "at the bottom". */
const STICK_THRESHOLD = 80;

/** Best subtitle for the chat header: presence or a last-seen line. */
function headerSubtitle(chat: ChatSummary | null): { text: string; online: boolean } | null {
  if (!chat?.peer) return chat?.name ? { text: "group", online: false } : null;
  const p = chat.peer;
  if (p.isOnline) return { text: "online", online: true };
  if (p.lastSeen) {
    const ls = lastSeenText(p.lastSeen);
    if (ls) return { text: ls, online: false };
  }
  return { text: `@${p.username}`, online: false };
}

export function ChatWindow({
  chatId,
  chat,
  currentUserId,
  onBack,
  onOpenProfile,
}: {
  chatId: string;
  chat: ChatSummary | null;
  currentUserId?: string;
  onBack?: () => void;
  onOpenProfile?: () => void;
}) {
  const { data: messages = [], isLoading, isError, error } = useMessages(chatId);
  const sendMessage = useSendMessage(chatId);
  const editMessage = useEditMessage(chatId);
  const deleteMessage = useDeleteMessage(chatId);
  const toggleReaction = useToggleReaction(chatId);
  const chatFlags = useChatFlags();

  const [replyTo, setReplyTo] = useState<MessageRow | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Only the ids matter to the reactions query; memoising on the joined string
  // keeps it from refetching on every unrelated re-render.
  const messageIds = useMemo(() => messages.map((m) => m.id), [messages]);
  const { data: reactions = {} } = useReactions(chatId, messageIds);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  /** Messages that arrived while the user was reading history. */
  const [unseen, setUnseen] = useState(0);
  const title = chat ? chatTitle(chat) : "Chat";
  const subtitle = headerSubtitle(chat);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setUnseen(0);
  }, []);

  // Jump to the newest message when opening a thread (instantly, no animation).
  // This synchronises an external system — the scroll container — rather than
  // deriving state, so the DOM write belongs in an effect.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatId]);

  // Follow new messages only when the user is already at the bottom; otherwise
  // count them so the jump button can show a badge.
  const prevCount = useRef(messages.length);
  const prevChatId = useRef(chatId);
  useEffect(() => {
    // Switching chats is not "new messages arrived".
    if (prevChatId.current !== chatId) {
      prevChatId.current = chatId;
      prevCount.current = messages.length;
      setUnseen(0);
      setAtBottom(true);
      return;
    }

    const added = messages.length - prevCount.current;
    prevCount.current = messages.length;
    if (added <= 0) return;

    // Ask the scroll container itself rather than mirroring React state: the
    // DOM is the source of truth here, and reading it keeps this effect from
    // needing to re-run every time `atBottom` flips.
    const el = scrollRef.current;
    const wasAtBottom = el
      ? el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD + 40
      : true;

    if (wasAtBottom) requestAnimationFrame(() => scrollToBottom("smooth"));
    else setUnseen((n) => n + added);
  }, [messages.length, chatId, scrollToBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    if (near !== atBottom) setAtBottom(near);
    if (near && unseen) setUnseen(0);
  };

  const notAvailable = (what: string) =>
    toast(what, { description: "This isn't wired up yet — coming soon." });

  // Mark the conversation read on open and whenever new messages land while it
  // is on screen, so the sidebar badge clears by itself.
  const markRead = chatFlags.mutate;
  useEffect(() => {
    if (!chatId || messages.length === 0) return;
    markRead({ chatId, read: true });
  }, [chatId, messages.length, markRead]);

  /** Scroll a quoted message into view and flash it. */
  const jumpToMessage = useCallback((messageId: string) => {
    const el = document.getElementById(`message-${messageId}`);
    if (!el) {
      toast("That message isn't loaded", {
        description: "Scroll further back to find it.",
      });
      return;
    }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightId(messageId);
    window.setTimeout(() => setHighlightId((cur) => (cur === messageId ? null : cur)), 1600);
  }, []);

  const deleteWithUndo = useCallback(
    (message: MessageRow) => {
      // Deletion is destructive and one tap away on touch, so confirm through
      // the toast rather than a modal — it keeps the thread visible.
      toast("Delete this message?", {
        description: message.content?.slice(0, 60) ?? "",
        action: {
          label: "Delete",
          onClick: () => deleteMessage.mutate(message.id),
        },
        cancel: { label: "Keep", onClick: () => {} },
      });
    },
    [deleteMessage]
  );

  const isEmpty = !isLoading && messages.length === 0;

  return (
    <div className="chat-window">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <header className="chat-header">
        {onBack && (
          <IconButton label="Back to chats" onClick={onBack} className="md:hidden">
            <ArrowBackIcon />
          </IconButton>
        )}

        <button onClick={onOpenProfile} className="chat-header-id">
          <Avatar label={title} src={chat?.peer?.image} size={40} online={chat?.peer?.isOnline} />
          <span className="min-w-0">
            <span className="chat-header-title">{title}</span>
            <span className={`chat-header-sub ${subtitle?.online ? "is-online" : ""}`}>
              {subtitle?.text ?? "\u00a0"}
            </span>
          </span>
        </button>

        <div className="chat-header-actions">
          {/* Calls are hidden on the narrowest phones so the title keeps its room. */}
          <IconButton
            label="Voice call"
            onClick={() => notAvailable("Voice calls")}
            className="hidden xs:flex"
          >
            <PhoneIcon />
          </IconButton>
          <IconButton
            label="Video call"
            onClick={() => notAvailable("Video calls")}
            className="hidden sm:flex"
          >
            <VideoIcon />
          </IconButton>
          <IconButton label="Chat info" onClick={onOpenProfile}>
            <MoreVertIcon />
          </IconButton>
        </div>
      </header>

      {/* ── Messages ───────────────────────────────────────────────────────── */}
      <div ref={scrollRef} onScroll={onScroll} className="chat-scroll chat-backdrop">
        <div className="chat-scroll-inner">
          {isLoading && <ThreadSkeleton />}

          {isError && (
            <div className="thread-error">
              {(error as Error)?.message ?? "Couldn't load messages"}
            </div>
          )}

          {isEmpty && (
            <div className="thread-empty">
              <div className="thread-empty-avatar">
                <Avatar label={title} src={chat?.peer?.image} size={96} online={chat?.peer?.isOnline} />
              </div>
              <h2 className="thread-empty-name">{title}</h2>
              {chat?.peer?.username && <p className="thread-empty-handle">@{chat.peer.username}</p>}
              {chat?.peer?.bio && <p className="thread-empty-bio">{chat.peer.bio}</p>}
              <span className="thread-empty-hint">
                No messages yet — say hello <span className="emoji-glyph">👋</span>
              </span>
            </div>
          )}

          {messages.length > 0 && (
            <MessageThread
              messages={messages}
              currentUserId={currentUserId}
              showAvatars={!!chat?.peer}
              avatarLabel={title}
              avatarSrc={chat?.peer?.image ?? null}
              reactions={reactions}
              onToggleReaction={(messageId, emoji) => toggleReaction.mutate({ messageId, emoji })}
              onReply={setReplyTo}
              onEdit={(messageId, content) => {
                editMessage.mutate(
                  { messageId, content },
                  {
                    onSuccess: () => setEditingId(null),
                    onError: (err) =>
                      toast.error((err as Error)?.message ?? "Couldn't edit message"),
                  }
                );
              }}
              onDelete={deleteWithUndo}
              editingId={editingId}
              onStartEdit={(m) => setEditingId(m.id)}
              onCancelEdit={() => setEditingId(null)}
              highlightId={highlightId}
              onJumpTo={jumpToMessage}
            />
          )}
        </div>
      </div>

      {/* ── Jump to latest ─────────────────────────────────────────────────── */}
      <button
        onClick={() => scrollToBottom("smooth")}
        aria-label="Jump to the latest message"
        className={`jump-btn ${!atBottom && messages.length > 0 ? "is-visible" : ""}`}
        tabIndex={atBottom ? -1 : 0}
      >
        <DownIcon />
        {unseen > 0 && <span className="jump-badge">{unseen > 99 ? "99+" : unseen}</span>}
      </button>

      {sendMessage.isError && (
        <p className="composer-error">
          {(sendMessage.error as Error)?.message ?? "Couldn't send message"}
        </p>
      )}

      {/* ── Composer ───────────────────────────────────────────────────────── */}
      <Composer
        sending={sendMessage.isPending}
        onUnavailable={notAvailable}
        replyTo={
          replyTo
            ? {
                id: replyTo.id,
                name:
                  replyTo.senderId === currentUserId
                    ? "yourself"
                    : replyTo.senderName ?? title,
                excerpt: replyTo.content ?? "",
              }
            : null
        }
        onCancelReply={() => setReplyTo(null)}
        onSend={(content) =>
          sendMessage.mutate(
            { content, replyToId: replyTo?.id ?? null },
            {
              onSuccess: () => {
                setReplyTo(null);
                requestAnimationFrame(() => scrollToBottom("smooth"));
              },
            }
          )
        }
      />
    </div>
  );
}

/** Shaped like real messages so the thread doesn't jump when they load. */
function ThreadSkeleton() {
  const widths = [58, 34, 72, 46, 62, 38];
  return (
    <div className="thread-skeleton" aria-hidden>
      {widths.map((w, i) => (
        <div key={i} className={`skeleton-row ${i % 3 === 2 ? "is-mine" : ""}`}>
          <span className="skeleton-bubble" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  );
}

function ArrowBackIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m12 19-7-7 7-7M5.5 12H19" />
    </svg>
  );
}
function PhoneIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}
function VideoIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m16 12.5 5.2 3.1a.7.7 0 0 0 1.05-.6V9a.7.7 0 0 0-1.05-.6L16 11.5" />
      <rect x="2" y="6" width="14" height="12" rx="3" />
    </svg>
  );
}
function MoreVertIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="12" cy="5" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="12" cy="19" r="1.75" />
    </svg>
  );
}
function DownIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 5v13M6 12.5l6 6 6-6" />
    </svg>
  );
}
