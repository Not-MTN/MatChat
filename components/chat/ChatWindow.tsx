"use client";
import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { chatTitle, lastSeenText } from "@/lib/chat-format";
import { useMessages, useSendMessage } from "@/lib/chat-queries";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";

const EMOJIS = [
  "😀", "😂", "😍", "🥰", "😎", "🤔", "😭", "😤", "🥺", "😴",
  "👍", "👎", "🙏", "👏", "🔥", "💯", "❤️", "💔", "💙", "✨",
  "🎉", "👀", "🤝", "💪", "🎁", "😉", "🙃", "😇", "🤯", "🥳",
];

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
  const scrollRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [atBottom, setAtBottom] = useState(true);

  const title = chat ? chatTitle(chat) : "Chat";
  const subtitle = headerSubtitle(chat);

  const stickToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // Auto-scroll on load and when a new message arrives, but only if the user
  // hasn't scrolled up to read history.
  useEffect(() => {
    if (atBottom) stickToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (near !== atBottom) setAtBottom(near);
  };

  const submit = () => {
    const content = draft.trim();
    if (!content || sendMessage.isPending) return;
    sendMessage.mutate(content, {
      onSuccess: () => {
        setDraft("");
        setShowEmoji(false);
        requestAnimationFrame(stickToBottom);
      },
      onError: (err) => console.error("send failed:", err),
    });
  };

  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Grow the composer as the draft wraps to multiple lines (capped height).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draft]);

  const notAvailable = (what: string) =>
    toast(what, {
      description: "This isn't wired up yet — coming soon.",
    });

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-canvas">
      {/* Header */}
      <header className="z-10 flex h-16 shrink-0 items-center gap-1 border-b border-line bg-panel/80 px-2 backdrop-blur-xl">
        {onBack && (
          <IconButton label="Back to chats" onClick={onBack} className="md:hidden">
            <ArrowBack />
          </IconButton>
        )}

        <button
          onClick={onOpenProfile}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-white/[0.04]"
        >
          <Avatar label={title} src={chat?.peer?.image} size={42} online={chat?.peer?.isOnline} />
          <span className="min-w-0">
            <span className="block truncate text-[16px] font-semibold leading-tight text-ink">
              {title}
            </span>
            <span
              className={`block truncate text-[13px] leading-tight ${
                subtitle?.online ? "text-online" : "text-mist"
              }`}
            >
              {subtitle?.text ?? "\u00a0"}
            </span>
          </span>
        </button>

        <IconButton label="Voice call" onClick={() => notAvailable("Voice calls")}>
          <Phone />
        </IconButton>
        <IconButton label="Video call" onClick={() => notAvailable("Video calls")}>
          <Video />
        </IconButton>
        <IconButton label="Chat info" onClick={onOpenProfile}>
          <MoreVert />
        </IconButton>
      </header>

      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="chat-backdrop min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6"
      >
        {isLoading && (
          <div className="flex items-center justify-center gap-1 py-10 text-mist">
            <Dots />
          </div>
        )}

        {isError && (
          <div className="mx-auto max-w-md rounded-xl bg-danger/10 px-4 py-3 text-center text-sm text-danger">
            {(error as Error)?.message ?? "Couldn't load messages"}
          </div>
        )}

        {!isLoading && messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="rounded-full bg-accent/10 p-2">
              <Avatar label={title} src={chat?.peer?.image} size={104} online={chat?.peer?.isOnline} />
            </div>
            <div>
              <div className="text-[22px] font-bold text-ink">{title}</div>
              {chat?.peer?.username && (
                <p className="text-sm text-accent">@{chat.peer.username}</p>
              )}
              {chat?.peer?.bio && (
                <p className="mx-auto mt-2 max-w-sm whitespace-pre-wrap text-sm leading-relaxed text-mist">
                  {chat.peer.bio}
                </p>
              )}
            </div>
            <span className="mt-1 rounded-full border border-line bg-panel px-4 py-1.5 text-sm text-fog">
              No messages here yet — say hello 👋
            </span>
          </div>
        )}

        <MessageGroup
          messages={messages}
          currentUserId={currentUserId}
          showAvatars={!!chat?.peer}
          avatarLabel={title}
          avatarSrc={chat?.peer?.image ?? null}
        />
      </div>

      {!atBottom && messages.length > 0 && (
        <button
          onClick={stickToBottom}
          aria-label="Jump to latest message"
          className="absolute bottom-[86px] left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-panel/95 text-mist shadow-lg backdrop-blur transition-all hover:text-ink"
        >
          <Down />
        </button>
      )}

      {sendMessage.isError && (
        <div className="px-5 pb-1 text-center text-xs text-danger">
          {(sendMessage.error as Error)?.message ?? "Couldn't send message"}
        </div>
      )}

      {/* Composer */}
      <div className="relative z-10 shrink-0 px-2 pb-2 sm:px-4 sm:pb-3">
        {showEmoji && (
          <div className="modal-in absolute bottom-full mb-2 left-2 right-2 sm:left-4 sm:right-4">
            <div className="rounded-2xl border border-line bg-panel-2/95 p-2 backdrop-blur-xl">
              <div className="flex max-h-40 flex-wrap gap-0.5 overflow-y-auto px-1 py-1">
                {EMOJIS.map((e) => (
                  <button
                    key={e}
                    onClick={() => {
                      setDraft((d) => d + e);
                      inputRef.current?.focus();
                    }}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-xl transition-transform hover:scale-110 hover:bg-white/5"
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 rounded-[24px] border border-line bg-panel-2 px-2 py-1.5 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.5)] transition-all focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/25">
          <button
            onClick={() => notAvailable("Attachments")}
            aria-label="Attach"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <Paperclip />
          </button>

          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="Message"
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label="Message"
            className="max-h-[132px] min-w-0 flex-1 resize-none self-center overflow-y-auto bg-transparent px-1 py-[9px] text-[15px] leading-snug text-ink placeholder:text-fog"
          />

          {draft.trim() ? (
            <button
              onClick={submit}
              disabled={sendMessage.isPending}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-[0_4px_14px_rgba(47,155,255,0.4)] transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
            >
              <Send />
            </button>
          ) : (
            <>
              <button
                onClick={() => setShowEmoji((v) => !v)}
                aria-label="Emoji"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/[0.06] ${
                  showEmoji ? "bg-white/[0.08] text-accent" : "text-mist hover:text-ink"
                }`}
              >
                <Smile />
              </button>
              <button
                onClick={() => notAvailable("Voice messages")}
                aria-label="Voice message"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
              >
                <Mic />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Render the thread: contiguous same-side messages are grouped into clusters
 * with the classic chat look — a slightly-rounded attachment between bubbles,
 * exactly one sender avatar at the bottom of each received cluster, and a small
 * centered pill whenever the date changes.
 */
function MessageGroup({
  messages,
  currentUserId,
  showAvatars,
  avatarLabel,
  avatarSrc,
}: {
  messages: MessageRow[];
  currentUserId?: string;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
}) {
  const avatarSize = 30;

  return (
    <div className="flex flex-col">
      {messages.map((m, idx) => {
        const mine = currentUserId ? m.senderId === currentUserId : false;
        const prev = messages[idx - 1];
        const prevMine = prev ? (currentUserId ? prev.senderId === currentUserId : false) : null;

        // Start a new visual cluster when the side flips, the sender differs, or
        // the gap between messages is large (a fresh burst).
        const newCluster = !prev || prevMine !== mine || m.senderId !== prev.senderId;
        const prevTs = prev ? new Date(prev.createdAt).getTime() : 0;
        const gapMins = prev ? (new Date(m.createdAt).getTime() - prevTs) / 60_000 : 0;
        const isBurst = newCluster || gapMins > 8;
        const dayChanged = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
        const next = messages[idx + 1];
        const nextMine = next ? (currentUserId ? next.senderId === currentUserId : false) : null;
        const nextSameBurst =
          next &&
          next.senderId === m.senderId &&
          nextMine === mine &&
          (new Date(next.createdAt).getTime() - new Date(m.createdAt).getTime()) / 60_000 <= 8 &&
          dayKey(next.createdAt) === dayKey(m.createdAt);
        // A bubble that visually continues into another (no bottom gap).
        const continuesBelow = !!nextSameBurst;

        // Sender avatar shows on the bottom-most bubble of a received cluster.
        const showAvatar =
          showAvatars && !mine && !nextSameBurst && nextMine !== mine;

        return (
          <React.Fragment key={m.id}>
            {(dayChanged || idx === 0) && <DayPill iso={m.createdAt} />}
            <div
              className={`message-enter flex w-full ${mine ? "justify-end" : "justify-start"} ${
                isBurst ? "mt-2.5" : "mt-[3px]"
              }`}
            >
              {!mine && (
                <span className="mr-1.5 flex w-[30px] shrink-0 items-end justify-center self-stretch">
                  {showAvatar ? (
                    <span className="mb-0.5">
                      <Avatar label={avatarLabel ?? "?"} src={avatarSrc} size={avatarSize} />
                    </span>
                  ) : null}
                </span>
              )}

              <Bubble
                mine={mine}
                content={m.content}
                createdAt={m.createdAt}
                editedAt={m.editedAt}
                top={isBurst}
                continuesBelow={continuesBelow}
              />
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function dayKey(iso: string): string {
  return new Date(iso).toDateString();
}

function dayLabel(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return "Today";
  const y = new Date(now - 86_400_000);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function DayPill({ iso }: { iso: string }) {
  return (
    <div className="my-3 flex justify-center">
      <span className="rounded-full bg-panel/90 px-3.5 py-1 text-[11px] font-medium uppercase tracking-wide text-mist shadow-sm ring-1 ring-line">
        {dayLabel(iso)}
      </span>
    </div>
  );
}

/** One message bubble with Telegram-style corner shaping. */
function Bubble({
  mine,
  content,
  createdAt,
  editedAt,
  top,
  continuesBelow,
}: {
  mine: boolean;
  content: string | null;
  createdAt: string;
  editedAt: string | null;
  top: boolean;
  continuesBelow: boolean;
}) {
  const OUTER = 18;
  const ATTACHED = 7;
  const timeColor = mine ? "text-white/70" : "text-mist/75";

  // Corner geometry for a "chat bubble chain":
  //   • the far corners (left for mine / right for theirs) are always round;
  //   • the near corners are round only on the first/last bubble of a cluster,
  //     and squared-off (small) where a bubble is attached to its neighbour.
  const topNear = top ? OUTER : ATTACHED; // not continuing from one above
  const bottomNear = continuesBelow ? ATTACHED : OUTER; // has one below

  const radius = mine
    ? {
        borderTopLeftRadius: OUTER,
        borderBottomLeftRadius: OUTER,
        borderTopRightRadius: topNear,
        borderBottomRightRadius: bottomNear,
      }
    : {
        borderTopRightRadius: OUTER,
        borderBottomRightRadius: OUTER,
        borderTopLeftRadius: topNear,
        borderBottomLeftRadius: bottomNear,
      };

  return (
    <div
      className={`${mine ? "bubble-out" : "bubble-in"} relative max-w-[80%] px-3 py-1.5 shadow-sm sm:max-w-[68%]`}
      style={radius}
    >
      <p className="whitespace-pre-wrap break-words text-[15px] leading-snug text-inherit">
        {content}
      </p>
      <span
        className={`float-right ml-2 mt-1.5 inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide ${timeColor}`}
      >
        {formatTime(createdAt)}
        {mine && <Check />}
        {editedAt ? <em className="not-italic opacity-70">· edited</em> : null}
      </span>
    </div>
  );
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Check() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="opacity-80">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function Dots() {
  return (
    <div className="flex gap-1">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="typing-dot h-1.5 w-1.5 rounded-full bg-mist"
          style={{ animationDelay: `${i * 0.15}s` }}
        />
      ))}
    </div>
  );
}

function ArrowBack() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 19-7-7 7-7M5 12h14" />
    </svg>
  );
}
function Phone() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}
function Video() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m16 13 5.2 3.1a.7.7 0 0 0 1.05-.6V8.5a.7.7 0 0 0-1.05-.6L16 11" />
      <rect x="2" y="6" width="14" height="12" rx="2.5" />
    </svg>
  );
}
function MoreVert() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="5" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="12" cy="19" r="1.7" />
    </svg>
  );
}
function Send() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" className="ml-0.5">
      <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
    </svg>
  );
}
function Paperclip() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}
function Smile() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" />
      <line x1="15" y1="9" x2="15.01" y2="9" />
    </svg>
  );
}
function Mic() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}
function Down() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
