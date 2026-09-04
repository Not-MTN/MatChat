"use client";
import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { chatTitle, lastSeenText } from "@/lib/chat-format";
import { useDeleteMessage, useEditMessage, useMessages, useSendMessage, useToggleReaction } from "@/lib/chat-queries";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const EMOJI_RANGES: Array<[number, number]> = [
  [0x1f300, 0x1f5ff], // symbols, faces, objects
  [0x1f600, 0x1f64f], // emoticons
  [0x1f680, 0x1f6ff], // transport/map
  [0x1f700, 0x1f77f],
  [0x1f780, 0x1f7ff],
  [0x1f800, 0x1f8ff],
  [0x1f900, 0x1f9ff], // supplemental symbols and pictographs
  [0x1fa70, 0x1faff], // symbols and pictographs extended-a
  [0x2600, 0x26ff],
  [0x2700, 0x27bf],
];
const EXTRA_EMOJIS = [
  "©️", "®️", "™️", "#️⃣", "*️⃣", "0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣",
  "🏳️‍🌈", "🏳️‍⚧️", "👨‍👩‍👧", "👨‍👩‍👦", "👩‍👩‍👧", "👨‍👨‍👦", "👩‍❤️‍👨", "👩‍❤️‍👩", "👨‍❤️‍👨",
  "👩‍💻", "👨‍💻", "🧑‍💻", "👩‍🚀", "👨‍🚀", "🧑‍🚀", "👩‍🍳", "👨‍🍳", "🧑‍🍳", "👩‍⚕️", "👨‍⚕️", "🧑‍⚕️",
];
const FLAG_EMOJIS = Array.from({ length: 26 }, (_, i) => 0x1f1e6 + i).flatMap((a) =>
  Array.from({ length: 26 }, (_, i) => String.fromCodePoint(a, 0x1f1e6 + i))
);
const EMOJIS = Array.from(
  new Set([
    ...QUICK_REACTIONS,
    ...EXTRA_EMOJIS,
    ...FLAG_EMOJIS,
    ...EMOJI_RANGES.flatMap(([start, end]) =>
      Array.from({ length: end - start + 1 }, (_, i) => String.fromCodePoint(start + i))
    ),
  ])
);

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
  const scrollRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [emojiQuery, setEmojiQuery] = useState("");
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null);
  const [moreMenuFor, setMoreMenuFor] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<MessageRow | null>(null);
  const [editing, setEditing] = useState<MessageRow | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);

  const title = chat ? chatTitle(chat) : "Chat";
  const subtitle = headerSubtitle(chat);
  const displayedEmojis = emojiQuery
    ? EMOJIS.filter((emoji) => emoji.includes(emojiQuery.trim()))
    : EMOJIS;
  const hasVisibleMessages = messages.some((message) => !message.deletedAt);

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowEmoji(false);
      setReactionPickerFor(null);
      setMoreMenuFor(null);
      setHighlightedMessageId(null);
      setReplyTo(null);
      setEditing(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (near !== atBottom) setAtBottom(near);
  };

  const submit = () => {
    const content = draft.trim();
    if (!content || sendMessage.isPending || editMessage.isPending) return;

    if (editing) {
      editMessage.mutate(
        { messageId: editing.id, content },
        {
          onSuccess: () => {
            setDraft("");
            setEditing(null);
            setShowEmoji(false);
          },
          onError: (err) => console.error("edit failed:", err),
        }
      );
      return;
    }

    sendMessage.mutate(
      { content, replyToId: replyTo?.id ?? null },
      {
        onSuccess: () => {
          setDraft("");
          setReplyTo(null);
          setShowEmoji(false);
          requestAnimationFrame(stickToBottom);
        },
        onError: (err) => console.error("send failed:", err),
      }
    );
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

  const startReply = (message: MessageRow) => {
    setMoreMenuFor(null);
    setReactionPickerFor(null);
    setEditing(null);
    setReplyTo(message);
    inputRef.current?.focus();
  };

  const startEdit = (message: MessageRow) => {
    setMoreMenuFor(null);
    setReactionPickerFor(null);
    setReplyTo(null);
    setEditing(message);
    setDraft(message.content ?? "");
    inputRef.current?.focus();
  };

  const clearComposerMode = () => {
    setMoreMenuFor(null);
    setReactionPickerFor(null);
    setReplyTo(null);
    setEditing(null);
    if (editing) setDraft("");
  };

  const reactToMessage = (messageId: string, emoji: string) => {
    toggleReaction.mutate({ messageId, emoji });
    setReactionPickerFor(null);
    setMoreMenuFor(null);
  };

  const copyMessage = async (message: MessageRow) => {
    if (!message.content || message.deletedAt) return;
    await navigator.clipboard.writeText(message.content);
    setMoreMenuFor(null);
    toast("Message copied");
  };

  const jumpToMessage = (messageId: string) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!el) {
      toast("Original message is outside the loaded history");
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlightedMessageId(messageId);
    window.setTimeout(() => setHighlightedMessageId((current) => (current === messageId ? null : current)), 1400);
  };

  const requestDelete = (message: MessageRow) => {
    setMoreMenuFor(null);
    if (window.confirm("Delete this message?")) deleteMessage.mutate(message.id);
  };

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

        {!isLoading && !hasVisibleMessages && (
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
          reactionPickerFor={reactionPickerFor}
          moreMenuFor={moreMenuFor}
          highlightedMessageId={highlightedMessageId}
          onToggleReactionPicker={(id) => {
            setMoreMenuFor(null);
            setReactionPickerFor((current) => (current === id ? null : id));
          }}
          onToggleMoreMenu={(id) => {
            setReactionPickerFor(null);
            setMoreMenuFor((current) => (current === id ? null : id));
          }}
          onReact={reactToMessage}
          onReply={startReply}
          onEdit={startEdit}
          onDelete={requestDelete}
          onCopy={copyMessage}
          onJumpToMessage={jumpToMessage}
        />
      </div>

      {!atBottom && hasVisibleMessages && (
        <button
          onClick={stickToBottom}
          aria-label="Jump to latest message"
          className="absolute bottom-[86px] left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-panel/95 text-mist shadow-lg backdrop-blur transition-all hover:text-ink"
        >
          <Down />
        </button>
      )}

      {(sendMessage.isError || editMessage.isError || deleteMessage.isError || toggleReaction.isError) && (
        <div className="px-5 pb-1 text-center text-xs text-danger">
          {(sendMessage.error as Error)?.message ||
            (editMessage.error as Error)?.message ||
            (deleteMessage.error as Error)?.message ||
            (toggleReaction.error as Error)?.message ||
            "Action failed"}
        </div>
      )}

      {/* Composer */}
      <div className="relative z-10 shrink-0 px-2 pb-2 sm:px-4 sm:pb-3">
        {(replyTo || editing) && (
          <div className="mb-1.5 flex items-center gap-2 rounded-2xl border border-line bg-panel-2/95 px-3 py-2 text-left shadow-sm">
            <span className="h-8 w-1 rounded-full bg-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-accent">
                {editing ? "Editing message" : "Replying"}
              </span>
              <span className="block truncate text-sm text-mist">
                {previewText(editing ?? replyTo)}
              </span>
            </span>
            <button
              onClick={clearComposerMode}
              aria-label="Cancel reply or edit"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
            >
              <Close />
            </button>
          </div>
        )}

        {showEmoji && (
          <div className="modal-in absolute bottom-full mb-2 left-2 right-2 sm:left-4 sm:right-4">
            <div className="rounded-2xl border border-line bg-panel-2/95 p-2 backdrop-blur-xl">
              <input
                value={emojiQuery}
                onChange={(e) => setEmojiQuery(e.target.value)}
                placeholder="Search emoji by typing/pasting one"
                className="mb-2 w-full rounded-xl border border-line bg-canvas/60 px-3 py-2 text-sm text-ink placeholder:text-fog outline-none focus:border-accent/50"
              />
              <div className="flex max-h-40 flex-wrap gap-0.5 overflow-y-auto px-1 py-1">
                {displayedEmojis.map((e) => (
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
              disabled={sendMessage.isPending || editMessage.isPending}
              aria-label={editing ? "Save edit" : "Send message"}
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
  reactionPickerFor,
  moreMenuFor,
  highlightedMessageId,
  onToggleReactionPicker,
  onToggleMoreMenu,
  onReact,
  onReply,
  onEdit,
  onDelete,
  onCopy,
  onJumpToMessage,
}: {
  messages: MessageRow[];
  currentUserId?: string;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactionPickerFor: string | null;
  moreMenuFor: string | null;
  highlightedMessageId: string | null;
  onToggleReactionPicker: (messageId: string) => void;
  onToggleMoreMenu: (messageId: string) => void;
  onReact: (messageId: string, emoji: string) => void;
  onReply: (message: MessageRow) => void;
  onEdit: (message: MessageRow) => void;
  onDelete: (message: MessageRow) => void;
  onCopy: (message: MessageRow) => void;
  onJumpToMessage: (messageId: string) => void;
}) {
  const avatarSize = 30;

  const visibleMessages = messages.filter((message) => !message.deletedAt);

  return (
    <div className="flex flex-col">
      {visibleMessages.map((m, idx) => {
        const mine = currentUserId ? m.senderId === currentUserId : false;
        const prev = visibleMessages[idx - 1];
        const prevMine = prev ? (currentUserId ? prev.senderId === currentUserId : false) : null;

        // Start a new visual cluster when the side flips, the sender differs, or
        // the gap between messages is large (a fresh burst).
        const newCluster = !prev || prevMine !== mine || m.senderId !== prev.senderId;
        const prevTs = prev ? new Date(prev.createdAt).getTime() : 0;
        const gapMins = prev ? (new Date(m.createdAt).getTime() - prevTs) / 60_000 : 0;
        const isBurst = newCluster || gapMins > 8;
        const dayChanged = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
        const next = visibleMessages[idx + 1];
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
              data-message-id={m.id}
              className={`message-enter flex w-full transition-all ${mine ? "justify-end" : "justify-start"} ${
                isBurst ? "mt-2.5" : "mt-[3px]"
              } ${highlightedMessageId === m.id ? "rounded-2xl bg-accent/10 py-1 ring-1 ring-accent/40" : ""}`}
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
                message={m}
                mine={mine}
                createdAt={m.createdAt}
                editedAt={m.editedAt}
                top={isBurst}
                continuesBelow={continuesBelow}
                reactionPickerOpen={reactionPickerFor === m.id}
                moreMenuOpen={moreMenuFor === m.id}
                onToggleReactionPicker={() => onToggleReactionPicker(m.id)}
                onToggleMoreMenu={() => onToggleMoreMenu(m.id)}
                onReact={(emoji) => onReact(m.id, emoji)}
                onReply={() => onReply(m)}
                onEdit={() => onEdit(m)}
                onDelete={() => onDelete(m)}
                onCopy={() => onCopy(m)}
                onJumpToMessage={onJumpToMessage}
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
  message,
  mine,
  createdAt,
  editedAt,
  top,
  continuesBelow,
  reactionPickerOpen,
  moreMenuOpen,
  onToggleReactionPicker,
  onToggleMoreMenu,
  onReact,
  onReply,
  onEdit,
  onDelete,
  onCopy,
  onJumpToMessage,
}: {
  message: MessageRow;
  mine: boolean;
  createdAt: string;
  editedAt: string | null;
  top: boolean;
  continuesBelow: boolean;
  reactionPickerOpen: boolean;
  moreMenuOpen: boolean;
  onToggleReactionPicker: () => void;
  onToggleMoreMenu: () => void;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCopy: () => void;
  onJumpToMessage: (messageId: string) => void;
}) {
  const OUTER = 18;
  const ATTACHED = 7;
  const timeColor = mine ? "text-white/70" : "text-mist/75";
  const deleted = !!message.deletedAt;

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
    <div className="group relative flex max-w-[80%] items-center gap-1 sm:max-w-[68%]">
      {!mine && !deleted && (
        <BubbleAction label="React" onClick={onToggleReactionPicker}>
          <SmileMini />
        </BubbleAction>
      )}

      <div
        className={`${mine ? "bubble-out" : "bubble-in"} relative min-w-0 px-3 py-1.5 shadow-sm`}
        style={radius}
      >
        {message.replyTo && (
          <button
            onClick={() => onJumpToMessage(message.replyTo!.id)}
            className="mb-1.5 block w-full rounded-xl bg-black/10 px-2 py-1 text-left text-xs ring-1 ring-white/10 transition-colors hover:bg-black/20"
          >
            <div className="font-semibold text-accent">{senderLabel(message.replyTo)}</div>
            <div className="truncate opacity-80">{previewText(message.replyTo)}</div>
          </button>
        )}
        <p className={`whitespace-pre-wrap break-words text-[15px] leading-snug text-inherit ${deleted ? "italic opacity-70" : ""}`}>
          {deleted ? "" : message.content}
        </p>
        <span
          className={`float-right ml-2 mt-1.5 inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide ${timeColor}`}
        >
          {formatTime(createdAt)}
          {mine && <Check />}
          {editedAt && !deleted ? <em className="not-italic opacity-70">· edited</em> : null}
        </span>

        {message.reactions.length > 0 && (
          <div className="clear-both mt-1.5 flex flex-wrap gap-1">
            {message.reactions.map((r) => (
              <button
                key={r.emoji}
                onClick={() => onReact(r.emoji)}
                className={`inline-flex h-6 items-center gap-1 rounded-full border px-1.5 text-xs transition-colors ${
                  r.reactedByMe
                    ? "border-accent/60 bg-accent/20 text-ink"
                    : "border-white/10 bg-black/10 text-inherit hover:bg-white/10"
                }`}
                aria-label={`React ${r.emoji}`}
              >
                <span>{r.emoji}</span>
                <span>{r.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {mine && !deleted && (
        <BubbleAction label="React" onClick={onToggleReactionPicker}>
          <SmileMini />
        </BubbleAction>
      )}

      <div className="flex opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        <BubbleAction label="Reply" onClick={onReply}>
          <ReplyIcon />
        </BubbleAction>
        {!deleted && message.content && (
          <BubbleAction label="Copy" onClick={onCopy}>
            <CopyIcon />
          </BubbleAction>
        )}
        {mine && !deleted && (
          <>
            <BubbleAction label="Edit" onClick={onEdit}>
              <EditIcon />
            </BubbleAction>
            <BubbleAction label="Delete" onClick={onDelete}>
              <TrashIcon />
            </BubbleAction>
          </>
        )}
        <BubbleAction label="More" onClick={onToggleMoreMenu}>
          <MoreSmall />
        </BubbleAction>
      </div>

      {moreMenuOpen && (
        <div className={`modal-in absolute top-full z-20 mt-1 min-w-36 overflow-hidden rounded-2xl border border-line bg-panel-2/95 p-1 text-sm shadow-xl backdrop-blur-xl ${mine ? "right-0" : "left-0"}`}>
          <MenuItem onClick={onReply}>Reply</MenuItem>
          {!deleted && <MenuItem onClick={onToggleReactionPicker}>React</MenuItem>}
          {!deleted && message.content && <MenuItem onClick={onCopy}>Copy text</MenuItem>}
          {mine && !deleted && <MenuItem onClick={onEdit}>Edit</MenuItem>}
          {mine && !deleted && <MenuItem danger onClick={onDelete}>Delete</MenuItem>}
        </div>
      )}

      {reactionPickerOpen && !deleted && (
        <div className={`modal-in absolute bottom-full z-20 mb-1 w-72 rounded-2xl border border-line bg-panel-2/95 p-2 shadow-xl backdrop-blur-xl ${mine ? "right-0" : "left-0"}`}>
          <div className="mb-1 flex gap-1 border-b border-line pb-1">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                onClick={() => onReact(emoji)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-lg transition-transform hover:scale-110 hover:bg-white/5"
              >
                {emoji}
              </button>
            ))}
          </div>
          <div className="flex max-h-44 flex-wrap gap-0.5 overflow-y-auto">
            {EMOJIS.map((emoji) => (
              <button
                key={emoji}
                onClick={() => onReact(emoji)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-lg transition-transform hover:scale-110 hover:bg-white/5"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}


function previewText(message: Pick<MessageRow, "content" | "deletedAt"> | null): string {
  if (!message) return "";
  if (message.deletedAt) return "Message";
  return message.content || "Message";
}

function senderLabel(sender: { senderName: string | null; senderUsername: string | null }): string {
  return sender.senderName || (sender.senderUsername ? `@${sender.senderUsername}` : "Message");
}


function MenuItem({
  children,
  danger = false,
  onClick,
}: {
  children: React.ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`block w-full rounded-xl px-3 py-2 text-left transition-colors hover:bg-white/[0.06] ${
        danger ? "text-danger" : "text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function BubbleAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
    >
      {children}
    </button>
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


function CopyIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}
function MoreSmall() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

function Close() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function SmileMini() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" />
      <line x1="15" y1="9" x2="15.01" y2="9" />
    </svg>
  );
}
function ReplyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 17-5-5 5-5" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}
function EditIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
    </svg>
  );
}
