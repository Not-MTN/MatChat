import { useT as usePersianText, Trans as PersianText, formatDate, translate, useFormat, type UiLanguage } from "@/lib/i18n";
import { announce } from "@/lib/announce";
/**
 * The message list and everything that renders inside it.
 *
 * Split out of ChatWindow.tsx, which had grown to ~2,700 lines mixing data
 * fetching, effects, popover coordination and this presentation layer. Nothing
 * here talks to the network or owns chat state: MessageGroup receives a page of
 * messages plus callbacks and renders it. That separation is what makes the
 * list mountable in scripts/ui-verify.ts, which previously could only inspect
 * ChatWindow as source text because the component could not be constructed in
 * a test.
 *
 * Behaviour is unchanged by the move.
 */
import { Trans } from "@/lib/i18n";
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { MessageRow } from "@/lib/chat-format";
import { attachmentLabel } from "@/lib/chat-format";
import { tokenizeMessage } from "@/lib/message-entities";
import { LinkPreviewCards } from "./LinkPreview";
import { SwipeReplyRow } from "./SwipeReplyRow";
import { ReadByPanel } from "./ReadByPanel";
import { Avatar } from "@/components/ui/Avatar";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { BoltZapIcon, SparklePrismIcon } from "@/components/ui/AppIcons";
import { extractMessageEffect } from "@/lib/chat-themes";
import { MessageAttachments } from "./MessageMedia";
import { MusicCard } from "@/components/music/MusicCard";
import { gameRefFromMessage, musicFromMessage, musicLabel, pollRefFromMessage } from "@/lib/chat-format";
import { PollBubble } from "./PollBubble";
import { GameCard } from "@/components/games/GameCard";
import { computeDisplayNameStyle } from "@/lib/discord-profile";
import {
  parseJumboMessage,
  resolveCustomEmoji,
  splitCustomEmojis,
  type CustomEmojiDef,
} from "@/lib/premium-emojis";
import {
  AddPackPopover,
  CustomEmojiInline,
  EmojiStatusBadge,
  InteractiveBurst,
} from "./CustomEmoji";
import { AnimatedEmoji } from "./AnimatedEmoji";
import {
  Check,
  CheckMini,
  DoubleCheck,
  EyeGlyph,
  ForwardMini,
  MoreSmall,
  PinMini,
  ReplyIcon,
  SmileMini,
  TimerIcon,
} from "./icons";

/**
 * Render the thread: contiguous same-side messages are grouped into clusters
 * with the classic chat look — a slightly-rounded attachment between bubbles,
 * exactly one sender avatar at the bottom of each received cluster, and a small
 * centered pill whenever the date changes.
 */
/** Stable no-op for row handlers that have no action to bind. */
const NOOP = () => {};

export const MessageGroup = React.memo(function MessageGroup({
  messages,
  currentUserId,
  group,
  showAvatars,
  avatarLabel,
  avatarSrc,
  reactionPickerFor,
  moreMenuFor,
  highlightedMessageId,
  memberUsernames,
  onMention,
  onHashtag,
  selectable,
  selectedIds,
  onToggleSelect,
  onToggleReactionPicker,
  onToggleMoreMenu,
  onReact,
  onShowReactors,
  translations,
  onJumpToMessage,
  onRetryMessage,
  showActions,
  onOpenTimed,
  onTimedExpired,
  onStartTimed,
  timedOpening,
  othersReadAt,
  receiptsVisible,
  secret,
  onStartReply,
  onLongPressSelect,
  scrollRef, virtualRef, virtualize = false,
}: {
  messages: MessageRow[];
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  virtualRef?: React.RefObject<{ scrollToMessage: (id: string) => boolean; offsetForMessage: (id: string) => number | null } | null>;
  virtualize?: boolean;
  currentUserId?: string;
  /** Everyone else has read up to this instant (ISO). Null = nobody has. */
  othersReadAt?: string | null;
  /** Whether receipts may be displayed at all (mutual privacy setting). */
  receiptsVisible?: boolean;
  /** Secret chat: suppress link previews (which would send URLs to the server). */
  secret?: boolean;
  group?: boolean;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactionPickerFor: string | null;
  moreMenuFor: string | null;
  highlightedMessageId: string | null;
  memberUsernames: Set<string>;
  onMention: (username: string) => void;
  onHashtag: (tag: string) => void;
  selectable: boolean;
  selectedIds: Set<string>;
  onToggleSelect: (messageId: string) => void;
  onToggleReactionPicker: (messageId: string) => void;
  onToggleMoreMenu: (messageId: string) => void;
  onReact: (messageId: string, emoji: string, isSuper?: boolean) => void;
  /** Long-press / right-click on a reaction pill: who reacted. */
  onShowReactors?: (messageId: string) => void;
  /** On-device translations for this thread, keyed by message id (7.14). */
  translations?: Record<string, string>;
  onJumpToMessage: (messageId: string) => void;
  onRetryMessage: (messageId: string) => void;
  /**
   * Whether the bubbles here get the hover action cluster (react, more). The thread
   * panel turns it off: those buttons anchor their popovers by message id, and in the
   * panel the same message is on screen twice, so a shared menu would open on the copy
   * hidden behind it. The panel carries its own row actions instead.
   */
  showActions?: boolean;
  /** Tap a locked timed tile to start its (server-owned) countdown. */
  onOpenTimed?: (messageId: string) => void;
  /** A revealed timed message's countdown reached zero — remove it (server sweep). */
  onTimedExpired?: () => void;
  /** A secret chat's self-destructing text came on screen: start its clock. */
  onStartTimed?: (messageId: string) => void;
  /**
   * The timed media whose download-before-open is running right now (one at a
   * time): its locked tile turns into a live progress indicator.
   */
  timedOpening?: { messageId: string; loaded: number; total: number | null } | null;
  /**
   * Swipe a message left to reply to it. Optional: a caller that does not
   * supply it gets rows that simply do not swipe — the search panel shows the
   * same message twice, and answering the gesture in both copies at once would
   * be ambiguous.
   */
  onStartReply?: (message: MessageRow) => void;
  /**
   * Hold a message to enter multi-select on it. Optional for the same reason
   * as onStartReply: a caller with no selection to enter gets rows that do not
   * respond to a hold.
   */
  onLongPressSelect?: (message: MessageRow) => void;
}) {
  "use no memo"; // virtualizer returns non-memoizable functions — compile skip is intentional
  const avatarSize = 30;
  const { openPopout } = useProfileCard();

  // Which message's read list is on screen, if any. Every row in the cluster
  // belongs to the same chat, so the chat id comes off the first one rather
  // than being threaded down as another prop.
  const [readByMessageId, setReadByMessageId] = useState<string | null>(null);
  const readByChatId = messages[0]?.chatId ?? null;

  const visibleMessages = useMemo(() => messages.filter((message) => !message.deletedAt), [messages]);
  /*
   * Stable per-row action bindings. Row-scoped closures (`() => onStartReply(m)`)
   * get a fresh identity on every render, which defeats React.memo on Bubble and
   * SwipeReplyRow and rebuilds every visible row on every parent update. These
   * maps bind each message id to its action once per data change instead; the
   * dispatchers read the latest callbacks through refs so a stale closure can
   * never fire.
   */
  const replyRef = useRef(onStartReply);
  const longPressRef = useRef(onLongPressSelect);
  useEffect(() => {
    replyRef.current = onStartReply;
    longPressRef.current = onLongPressSelect;
  });
  const rowReply = useMemo(() => {
    const map = new Map<string, () => void>();
    for (const message of visibleMessages) map.set(message.id, () => replyRef.current?.(message));
    return map;
  }, [visibleMessages]);
  const rowLongPress = useMemo(() => {
    const map = new Map<string, () => void>();
    for (const message of visibleMessages) map.set(message.id, () => longPressRef.current?.(message));
    return map;
  }, [visibleMessages]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [margin, setMargin] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [playingIds, setPlayingIds] = useState<Set<string>>(() => new Set());
  const enabled = virtualize && !!scrollRef && typeof ResizeObserver !== "undefined";
  const pinned = useMemo(() => new Set([focusedId, readByMessageId, moreMenuFor, reactionPickerFor, ...playingIds].filter((id): id is string => !!id)),
    [focusedId, readByMessageId, moreMenuFor, reactionPickerFor, playingIds]);
  const indexById = useMemo(() => new Map(visibleMessages.map((message, index) => [message.id, index])), [visibleMessages]);
  // eslint-disable-next-line react-hooks/incompatible-library -- @tanstack/react-virtual returns functions React cannot memoize; "use no memo" above opts this component out of compilation deliberately.
  const virtualizer = useVirtualizer({ count: visibleMessages.length, enabled, getScrollElement: () => scrollRef?.current ?? null,
    getItemKey: (index) => visibleMessages[index]?.id ?? index, estimateSize: (index) => visibleMessages[index]?.attachments?.length ? 220 : 76,
    overscan: 8, scrollMargin: margin,
    rangeExtractor: (range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      for (const id of pinned) { const index = indexById.get(id); if (index !== undefined) indexes.add(index); }
      return [...indexes].sort((a, b) => a - b);
    },
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    const update = () => {
      const el = scrollRef?.current, list = listRef.current;
      if (el && list) setMargin(list.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop);
    };
    const frame = requestAnimationFrame(update);
    const observer = new ResizeObserver(update);
    if (scrollRef?.current) observer.observe(scrollRef.current);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [enabled, scrollRef, visibleMessages.length]);
  useImperativeHandle(virtualRef, () => ({ scrollToMessage: (id: string) => {
    const index = visibleMessages.findIndex((message) => message.id === id);
    if (!enabled || index < 0) return false;
    virtualizer.scrollToIndex(index, { align: "center" });
    return true;
  }, offsetForMessage: (id: string) => {
    const index = indexById.get(id);
    return enabled && index !== undefined ? virtualizer.getOffsetForIndex(index, "start")?.[0] ?? null : null;
  } }), [enabled, visibleMessages, indexById, virtualizer]);
  const items = enabled ? virtualizer.getVirtualItems() : visibleMessages.map((_, index) => ({ index, key: index, start: 0 }));
  const rowId = (target: EventTarget | null) => (target as HTMLElement | null)?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
  const setPlaying = (target: EventTarget | null, playing: boolean) => {
    const id = rowId(target); if (!id) return;
    setPlayingIds((old) => { const next = new Set(old); if (playing) next.add(id); else next.delete(id); return next; });
  };
  return (
    <div ref={listRef} className={enabled ? "relative" : "flex flex-col"} style={enabled ? { height: virtualizer.getTotalSize() } : undefined}
      onFocusCapture={(event) => { const id = rowId(event.target); if (id) setFocusedId(id); }}
      onPlayCapture={(event) => setPlaying(event.target, true)} onPauseCapture={(event) => setPlaying(event.target, false)} onEndedCapture={(event) => setPlaying(event.target, false)}>
      {items.map((item) => {
        const idx = item.index;
        const m = visibleMessages[idx];
        if (!m) return null;
        const mine = currentUserId ? m.senderId === currentUserId : false;
        const prev = visibleMessages[idx - 1];
        const prevMine = prev ? (currentUserId ? prev.senderId === currentUserId : false) : null;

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
        const continuesBelow = !!nextSameBurst;

        const showAvatar =
          showAvatars && !mine && !nextSameBurst && nextMine !== mine;

        // In a group every sender has their own avatar and a coloured name shown
        // at the start of their burst; in a DM the single peer avatar/name is
        // used for the whole thread.
        const senderImage = group ? m.senderImage : (avatarSrc ?? null);
        const senderLabelText = group
          ? m.senderName || (m.senderUsername ? `@${m.senderUsername}` : null)
          : avatarLabel ?? null;
        const showName = group && !mine && isBurst && !!senderLabelText;

        // Service notices are narration, not correspondence: centred, no
        // bubble, avatar, author or actions. They are still real messages, so
        // they take part in day grouping like everything else.
        if (m.type === "system") {
          return (
            <div key={m.id} data-index={idx} ref={enabled ? virtualizer.measureElement : undefined} style={enabled ? { position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${item.start - margin}px)` } : undefined}>
              {dayChanged && <DayPill iso={m.createdAt} />}
              <SystemNotice text={m.content ?? ""} />
            </div>
          );
        }

        return (
          <div key={m.id} data-index={idx} ref={enabled ? virtualizer.measureElement : undefined} style={enabled ? { position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${item.start - margin}px)` } : undefined}>
            {dayChanged && <DayPill iso={m.createdAt} />}
            <div
              data-message-id={m.id}
              className={`message-enter w-full transition-colors ${
                isBurst ? "mt-2.5" : "mt-[3px]"
              } ${highlightedMessageId === m.id ? "rounded-2xl bg-accent/10 py-1 ring-1 ring-accent/40" : ""}`}
            >
              {/*
               * Swipe left → reply, instantly. Off while multi-select is open
               * (a drag there means "select", not "reply") and when the caller
               * supplied no reply handler at all.
               */}
              <SwipeReplyRow
                enabled={!!onStartReply && !selectable}
                onReply={rowReply.get(m.id) ?? NOOP}
                onLongPress={onLongPressSelect ? rowLongPress.get(m.id) : undefined}
              >
              <div className={`flex w-full ${mine ? "justify-end" : "justify-start"}`}>
              {!mine && (
                <span className="me-1.5 flex w-[30px] shrink-0 items-end justify-center self-stretch">
                  {showAvatar ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        if (!m.senderId) return;
                        e.stopPropagation();
                        openPopout(m.senderId, e.currentTarget);
                      }}
                      className="mb-0.5 cursor-pointer rounded-full transition-transform hover:scale-105 focus:outline-none"
                      aria-label={
                        group
                          ? m.senderName || `@${m.senderUsername ?? "user"}`
                          : avatarLabel ?? "Profile"
                      }
                    >
                      <Avatar
                        label={group ? m.senderName || `@${m.senderUsername ?? "?"}` : avatarLabel ?? "?"}
                        src={senderImage}
                        size={avatarSize}
                        decoration={m.senderDecoration}
                        shape={m.senderProfileStyle?.avatarShape}
                      />
                    </button>
                  ) : null}
                </span>
              )}

              <Bubble
                message={m}
                mine={mine}
                group={!!group}
                secret={secret}
                createdAt={m.createdAt}
                editedAt={m.editedAt}
                top={isBurst}
                continuesBelow={continuesBelow}
                senderName={showName ? senderLabelText : null}
                reactActive={reactionPickerFor === m.id}
                moreActive={moreMenuFor === m.id}
                onToggleReactionPicker={onToggleReactionPicker}
                onToggleMoreMenu={onToggleMoreMenu}
                onReact={onReact}
                onShowReactors={onShowReactors}
                translated={translations?.[m.id]}
                onJumpToMessage={onJumpToMessage}
                onRetry={onRetryMessage}
                showActions={showActions}
                seen={
                  !!receiptsVisible &&
                  !!othersReadAt &&
                  new Date(m.createdAt).getTime() <= new Date(othersReadAt).getTime()
                }
                memberUsernames={memberUsernames}
                onMention={onMention}
                onHashtag={onHashtag}
                selectable={selectable}
                selected={selectedIds.has(m.id)}
                onToggleSelect={onToggleSelect}
                onOpenTimed={onOpenTimed}
                onTimedExpired={onTimedExpired}
                onStartTimed={onStartTimed}
                timedOpening={timedOpening}
                onShowReadBy={group ? setReadByMessageId : undefined}
                onReply={onStartReply ? rowReply.get(m.id) : undefined}
              />
              </div>
              </SwipeReplyRow>
            </div>
          </div>
        );
      })}

      {/* Mounted only while open: the panel runs a query, and mounting it on
          every cluster would make a QueryClient a requirement of rendering a
          message list at all. */}
      {readByMessageId && (
        <ReadByPanel
          open
          onClose={() => setReadByMessageId(null)}
          chatId={readByChatId}
          messageId={readByMessageId}
        />
      )}
    </div>
  );
});

export function dayKey(iso: string): string {
  return new Date(iso).toDateString();
}

/**
 * "Today" / "Yesterday" / a long date.
 *
 * Exported because the jump pill says which day it is jumping to, and two
 * spellings of the same day in the same thread would be a bug you read rather
 * than a bug you see.
 */
export function dayLabel(iso: string, now = Date.now(), language: UiLanguage = "en"): string {
  const d = new Date(iso);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return translate(language, "Today");
  const y = new Date(now - 86_400_000);
  if (d.toDateString() === y.toDateString()) return translate(language, "Yesterday");
  const sameYear = d.getFullYear() === today.getFullYear();
  return formatDate(language, d, {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/**
 * Telegram-style typing row at the bottom of the thread: bouncing dots in an
 * incoming bubble, plus the "is typing…" label the header also uses.
 */
export function TypingIndicator({
  label,
  showAvatar,
  avatarLabel,
  avatarSrc,
}: {
  label: string;
  showAvatar: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
}) {
  return (
    <div
      data-typing-indicator=""
      aria-live="polite"
      className="message-enter mt-2.5 flex w-full justify-start"
    >
      {showAvatar ? (
        <span className="me-1.5 flex w-[30px] shrink-0 items-end justify-center self-stretch">
          <span className="mb-0.5">
            <Avatar label={avatarLabel ?? "?"} src={avatarSrc} size={30} />
          </span>
        </span>
      ) : (
        <span className="me-1.5 w-[30px] shrink-0" aria-hidden="true" />
      )}
      <div className="inline-flex max-w-[min(82%,560px)] items-end gap-2 sm:max-w-[min(70%,620px)]">
        <div
          className="bubble-in typing-dots relative flex items-center gap-1 px-3 py-2.5 shadow-sm"
          style={{ borderRadius: "var(--radius-bubble, 16px)" }}
        >
          <span className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-current" />
          <span className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-current" />
          <span className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-current" />
        </div>
        <span className="pb-1 text-[12px] font-medium text-accent">{label}</span>
      </div>
    </div>
  );
}

/** A centred, non-interactive line describing something that happened. */
export function SystemNotice({ text }: { text: string }) {
  return (
    <div className="my-2 flex justify-center px-6">
      <span className="rounded-full bg-panel/60 px-3 py-1 text-center text-[12px] leading-snug text-mist ring-1 ring-line/50 backdrop-blur-sm">
        {text}
      </span>
    </div>
  );
}

/** Compact view counts: 1.2K rather than 1243. */
export function formatViews(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

function DayPill({ iso }: { iso: string }) {
  const fmt = useFormat();
  // "Today" is relative to when the pill mounted — Date.now() in render is
  // impure (React may repeat a render), so the clock is sampled once.
  const [now] = useState(() => Date.now());
  return (
    <div className="my-3 flex justify-center">
      <span className="rounded-full bg-panel/80 px-3.5 py-1 text-[11px] font-medium uppercase tracking-wide text-mist shadow-sm ring-1 ring-line/60 backdrop-blur-sm">
        {dayLabel(iso, now, fmt.language)}
      </span>
    </div>
  );
}

/** One message bubble with Telegram-style corner shaping. */
export const Bubble = React.memo(function Bubble({
  message,
  mine,
  group,
  createdAt,
  editedAt,
  top,
  continuesBelow,
  senderName,
  reactActive,
  moreActive,
  onToggleReactionPicker,
  onToggleMoreMenu,
  onReact,
  onShowReactors,
  translated,
  onJumpToMessage,
  onRetry,
  onReply,
  showActions = true,
  seen,
  memberUsernames,
  onMention,
  onHashtag,
  selectable,
  selected,
  onToggleSelect,
  onOpenTimed,
  onTimedExpired,
  onStartTimed,
  timedOpening,
  secret,
  onShowReadBy,
}: {
  message: MessageRow;
  mine: boolean;
  /** Multi-person chat: changes only how a few labels are worded. */
  group?: boolean;
  /** Secret chat: no link previews (they would send URLs to the server). */
  secret?: boolean;
  createdAt: string;
  editedAt: string | null;
  top: boolean;
  continuesBelow: boolean;
  /** Coloured sender name shown above a group bubble (start of a burst). */
  senderName?: string | null;
  reactActive: boolean;
  moreActive: boolean;
  onToggleReactionPicker: (messageId: string) => void;
  onToggleMoreMenu: (messageId: string) => void;
  onReact: (messageId: string, emoji: string, isSuper?: boolean) => void;
  /** Long-press / right-click on a reaction pill: who reacted. */
  onShowReactors?: (messageId: string) => void;
  /** A translated body shown instead of the original (7.14). */
  translated?: string;
  onJumpToMessage: (messageId: string) => void;
  onRetry: (messageId: string) => void;
  /** The pointer route to reply (4.23) — a button, beside react and ⋮. */
  onReply?: () => void;
  /** False hides the hover action cluster; see MessageGroup's prop of the same name. */
  showActions?: boolean;
  /** This message has been read by everyone else in the chat. */
  seen?: boolean;
  /** Usernames actually in this chat — only these render as live mentions. */
  memberUsernames: Set<string>;
  onMention: (username: string) => void;
  onHashtag: (tag: string) => void;
  /** Selection mode is active, so a tap toggles instead of opening actions. */
  selectable: boolean;
  selected: boolean;
  onToggleSelect: (messageId: string) => void;
  /** Tap a locked timed tile to start its (server-owned) countdown. */
  onOpenTimed?: (messageId: string) => void;
  /** A revealed timed message's countdown reached zero — remove it. */
  onTimedExpired?: () => void;
  /** A secret chat's self-destructing text came on screen: start its clock. */
  onStartTimed?: (messageId: string) => void;
  /** Download progress while this timed tile's open flow runs (one at a time). */
  timedOpening?: { messageId: string; loaded: number; total: number | null } | null;
  /**
   * Group chats only: opens the "who has seen this" panel for a message. Takes
   * the id so the parent can pass ONE stable function to every bubble; a
   * per-row closure would defeat this component's memo and re-render every
   * bubble in the cluster whenever the list re-renders.
   */
  onShowReadBy?: (messageId: string) => void;
}) {
  const OUTER = "var(--radius-bubble, 16px)";
  const ATTACHED = "7px";
  const deleted = !!message.deletedAt;
  const { openPopout } = useProfileCard();
  // "read" only ever applies to a message that actually reached the server.
  // Only your own messages in a group have an audience worth listing.
  const readByTap = useMemo(
    () => (mine && group && onShowReadBy ? () => onShowReadBy(message.id) : undefined),
    [mine, group, onShowReadBy, message.id]
  );

  // Long-press on a reaction pill opens the roster of who reacted. The timer
  // lives in a ref so pointerup/leave/cancel can clear it without juggling
  // listeners on a synthetic event (whose currentTarget is nulled on dispatch).
  const rosterHoldTimer = useRef<number | null>(null);
  const cancelRosterHold = useCallback(() => {
    if (rosterHoldTimer.current !== null) {
      window.clearTimeout(rosterHoldTimer.current);
      rosterHoldTimer.current = null;
    }
  }, []);
  const startRosterHold = useCallback(() => {
    if (!onShowReactors) return;
    cancelRosterHold();
    rosterHoldTimer.current = window.setTimeout(() => {
      rosterHoldTimer.current = null;
      onShowReactors(message.id);
    }, 450);
  }, [onShowReactors, message.id, cancelRosterHold]);
  useEffect(() => cancelRosterHold, [cancelRosterHold]);

  const status: DeliveryStatus = message.pending
    ? "pending"
    : message.failed
      ? "failed"
      : seen
        ? "read"
        : "sent";
  const handleRetry = useCallback(() => onRetry(message.id), [onRetry, message.id]);

  const topNear = top ? OUTER : ATTACHED;
  const bottomNear = continuesBelow ? ATTACHED : OUTER;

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

  // The action cluster sits on the inward-facing edge of the bubble so it never
  // runs off the side of the screen. (incoming bubble on the left → icons to the
  // right; outgoing bubble on the right → icons to the left)
  /*
   * 4.23 — three verbs, horizontal, one row.
   *
   * The cluster used to be a vertical stack of two round buttons pinned to the
   * bottom of the bubble, which is a lot of empty column for two icons and, on a
   * phone, sat under the thumb. Reply belongs here too: it is the most common
   * thing anyone does to a message, and until now the only pointer route to it
   * was a swipe or a double-click.
   */
  const actions = showActions && !deleted && (
    <div className="bubble-actions flex shrink-0 items-center gap-0.5 self-end pb-0.5">
      <BubbleAction
        label="React"
        active={reactActive}
        onTriggerClick={onToggleReactionPicker}
        triggerFor={message.id}
        kind="react"
      >
        <SmileMini />
      </BubbleAction>
      {onReply ? (
        <button
          type="button"
          data-reply-trigger={message.id}
          onClick={onReply}
          aria-label="Reply"
          title="Reply"
          className="flex h-7 w-7 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink active:bg-pressed"
        >
          <ReplyIcon />
        </button>
      ) : null}
      <BubbleAction
        label="More actions"
        active={moreActive}
        onTriggerClick={onToggleMoreMenu}
        triggerFor={message.id}
        kind="more"
      >
        <MoreSmall />
      </BubbleAction>
    </div>
  );

  // A lone sticker with no caption is drawn straight on the wallpaper, like
  // Telegram: no bubble fill, the time sits in a small floating pill.
  const stickerOnly =
    !deleted &&
    message.attachments.length === 1 &&
    message.attachments[0].type === "sticker" &&
    !message.content &&
    !message.replyTo;

  const musicOnly =
    !deleted &&
    message.type === "music" &&
    (message.attachments.length === 0 ||
      (message.attachments.length === 1 && message.attachments[0].type === "audio"));

  /**
   * A poll draws its own bubble: bars, tallies and a ballot.
   *
   * The question is `messages.content`, so the poll branch has to come BEFORE the
   * text branches — otherwise every poll would render its question twice, once as
   * a paragraph and once inside the card. `pollRefFromMessage` returns null for a
   * row whose metadata is malformed (or for a poll whose message was deleted),
   * and the row then falls through to the ordinary text branch.
   */
  const poll = !deleted ? pollRefFromMessage(message) : null;

  /**
   * A game card draws its own bubble: status, board and the invite controls.
   * Like the poll, the branch comes before the text branches — the card's
   * content is null, but a deleted-card row falls through to the ordinary path
   * rather than rendering an empty game shell. `gameRefFromMessage` returns
   * null on malformed metadata, so a broken card degrades to "Game" text.
   */
  const game = !deleted ? gameRefFromMessage(message) : null;

  // Timed/self-destructing media. Before anybody opens it the server sends the
  // row with the content withheld (locked tile); after a recipient opens it the
  // same row carries the real attachment plus the one shared countdown.
  //
  // The sender is never locked out of their own media: the server keeps sending
  // them the attachment (it is their content, and looking at it does not spend
  // the recipient's single viewing window), so `attachments.length` is the real
  // signal for "the bytes are still withheld from ME". Rendering off that
  // instead of off `mine` means a stale client that still holds a locked row
  // shows the tile rather than an empty bubble.
  /**
   * A secret chat's self-destructing TEXT. Same clock and same sweep as timed
   * media, with nothing to download: the words are already on the device (they
   * had to be, to be read at all), so the timer is the whole feature — it says
   * how long the sentence stays on this screen, and when it runs out the
   * plaintext is dropped here and the row is swept on the server.
   *
   * Told apart from a SEALED timed photo by the message's own type: both arrive
   * with no attachments (the server withholds the bytes of one and the words of
   * the other), but only one of them is a sentence with a countdown on it.
   * Without this the locked-tile branch below claims the message first and the
   * reader is shown "Timed photo" over a line of text.
   */
  const timedText =
    secret &&
    !deleted &&
    !!message.timedSeconds &&
    message.attachments.length === 0 &&
    message.type === "text";

  const isTimedMedia = !deleted && !!message.timedSeconds && !stickerOnly && !timedText && !musicOnly;
  const timedLocked = isTimedMedia && message.attachments.length === 0;
  /** Mine, revealed, but nobody else has opened it yet: no clock is running. */
  const timedWaiting = isTimedMedia && !message.timedOpenedAt && !timedLocked;
  /** This tile's download-before-open flow is running right now. */
  const timedDownloading = !!timedOpening && timedOpening.messageId === message.id;
  // The clock is the server's, and it starts for everybody when the first
  // recipient actually sees the message. Seeing your own does not start it —
  // reading what you wrote must not spend the window you gave away.
  //
  // A device that could not OPEN the message has not seen it either. Starting the
  // clock from a locked row would burn the message for the device that can read
  // it: open the chat on a new laptop, and the sentence is gone from the phone
  // before anybody has read it.
  const unreadable = !!message.secretLocked;
  useEffect(() => {
    if (!timedText || mine || message.timedOpenedAt || unreadable) return;
    onStartTimed?.(message.id);
  }, [timedText, mine, message.timedOpenedAt, unreadable, message.id, onStartTimed]);
  const timedKind =
    message.type === "video"
      ? "video"
      : message.type === "video_message"
        ? "video message"
        : message.type === "gif"
          ? "animation"
          : "photo";


  const [inkRevealed, setInkRevealed] = useState(false);
  const [fxReplayKey, setFxReplayKey] = useState(0);
  const parsedFx = extractMessageEffect(message.content);
  const effectiveContent = message.content ? parsedFx.cleanText : message.content;
  const fxBubbleClass =
    parsedFx.effect === "slam"
      ? "msg-fx-slam"
      : parsedFx.effect === "loud"
        ? "msg-fx-loud"
        : parsedFx.effect === "gentle"
          ? "msg-fx-gentle"
          : parsedFx.effect === "laser"
            ? "msg-fx-laser"
            : "";

  const bubble = (
    <div
      key={fxReplayKey > 0 ? `${message.id}-fx-${fxReplayKey}` : undefined}
      data-bubble={message.id}
      dir="auto"
      className={
        stickerOnly
          ? "sticker-bubble relative min-w-0 px-0 py-0"
          : `${mine ? "bubble-out" : "bubble-in"} ${fxBubbleClass} relative min-w-0 px-3 py-1.5 shadow-sm`
      }
      style={stickerOnly ? undefined : radius}
    >
      {message.pinnedAt && (
        <div
          className={`mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider ${
            mine ? "text-out-meta" : "text-accent"
          }`}
        >
          <PinMini />
          <Trans text={"Pinned"} />
        </div>
      )}
      {(message.isForwarded || message.forwardedFrom) && (
        <div
          className={`mb-0.5 flex items-center gap-1 text-[11px] italic ${
            mine ? "text-out-meta" : "text-mist"
          }`}
        >
          <ForwardMini />
          <span>
            <Trans text={"Forwarded"} />{message.forwardedFromName ? ` from ${message.forwardedFromName}` : ""}
          </span>
          {/* A forwarded copy carries the original author's standing, so the tick
              travels with it — and stops travelling the day it is revoked. */}
          <OfficialMark id={message.forwardedFrom} size={11} />
        </div>
      )}
      {senderName && !mine && (
        <div
          className="mb-0.5 flex max-w-[92%] items-center gap-1 truncate text-[13px] font-semibold leading-tight"
          style={{ color: "var(--mc-name-color, " + senderNameColor(message.senderId) + ")" }}
        >
          <button
            type="button"
            onClick={(e) => {
              if (!message.senderId) return;
              e.stopPropagation();
              openPopout(message.senderId, e.currentTarget);
            }}
            style={computeDisplayNameStyle(message.senderProfileStyle)}
            className="truncate hover:underline focus:outline-none"
          >
            {senderName}
          </button>
          <EmojiStatusBadge emojiStatus={message.senderEmojiStatus} size={13} />
          <OfficialMark id={message.senderId} size={12} />
        </div>
      )}
      {message.replyTo && (
        <button
          onClick={() => onJumpToMessage(message.replyTo!.id)}
          className="reply-quote mb-1.5 flex w-full items-center gap-2 rounded-xl bg-black/10 px-2 py-1 text-start text-xs ring-1 ring-white/10 transition-colors hover:bg-black/20"
        >
          {/*
            Replying to a photo used to say "Photo" — the reader had to jump to
            the original to remember WHICH photo, which defeats the point of a
            quote. The thumbnail is the same object the media bubble loads, at
            34 px: no extra request beyond the one the browser already has for
            the full-size image in most cases, and `loading="lazy"` when it does
            not.
          */}
          {message.replyTo.thumbUrl && message.replyTo.thumbMime?.startsWith("image/") ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={message.replyTo.thumbUrl}
              alt=""
              width={34}
              height={34}
              loading="lazy"
              decoding="async"
              className="h-[34px] w-[34px] shrink-0 rounded-md object-cover"
            />
          ) : null}
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-accent">{senderLabel(message.replyTo)}</span>
            <span className="block truncate opacity-80">{previewText(message.replyTo)}</span>
          </span>
        </button>
      )}
      {musicOnly ? (
        <div className="flex flex-col">
          <MusicCard message={message} mine={mine} />
          <div className="mt-1 flex justify-end">
            <TimeRow
              mine={mine}
              createdAt={createdAt}
              editedAt={editedAt}
              status={status}
              onRetry={handleRetry}
              onTap={readByTap}
              viewCount={message.viewCount ?? null}
            />
          </div>
        </div>
      ) : poll ? (
        <div className="flex flex-col">
          <PollBubble message={message} mine={mine} />
          <div className="mt-1 flex justify-end">
            <TimeRow
              mine={mine}
              createdAt={createdAt}
              editedAt={editedAt}
              status={status}
              onRetry={handleRetry}
              onTap={readByTap}
              viewCount={message.viewCount ?? null}
            />
          </div>
        </div>
      ) : game ? (
        <div className="flex flex-col">
          <GameCard message={message} mine={mine} />
          <div className="mt-1 flex justify-end">
            <TimeRow
              mine={mine}
              createdAt={createdAt}
              editedAt={editedAt}
              status={status}
              onRetry={handleRetry}
              onTap={readByTap}
              viewCount={message.viewCount ?? null}
            />
          </div>
        </div>
      ) : stickerOnly ? (
        <div className="relative">
          <InteractiveBurst emoji="🎉">
            <MessageAttachments attachments={message.attachments} mine={mine} caption={null} />
          </InteractiveBurst>
          <span className="sticker-time pointer-events-none absolute -bottom-0.5 end-0 inline-flex select-none items-center gap-1 rounded-full bg-black/45 px-1.5 py-0.5 text-[10px] font-medium leading-none tracking-wide text-white/90 backdrop-blur-sm">
            <ClockText iso={createdAt} />
            {mine && <DeliveryMark status={status} onRetry={handleRetry} onTap={readByTap} />}
          </span>
        </div>
      ) : timedLocked ? (
        <div className="flex flex-col items-center gap-1 py-1">
          <button
            type="button"
            onClick={() => onOpenTimed?.(message.id)}
            disabled={!onOpenTimed || timedDownloading}
            className={`flex w-full flex-col items-center gap-1 rounded-xl px-3 py-2 text-center transition-colors ${
              onOpenTimed && !timedDownloading ? "hover:bg-black/5 active:bg-black/10" : "cursor-default"
            }`}
            aria-label={`Open timed ${timedKind}`}
          >
            <span
              className={`flex h-9 w-9 items-center justify-center rounded-full ${
                mine ? "bg-black/10 text-inherit" : "bg-accent/15 text-accent"
              }`}
            >
              {message.type === "video" || message.type === "video_message" ? (
                <VideoMini />
              ) : (
                <CameraMini />
              )}
            </span>
            <span className="text-[13px] font-semibold text-inherit">
              <Trans text={"Timed"} /> {timedKind}
            </span>
            <span
              className={`text-[11px] leading-tight ${
                mine ? "opacity-70" : "opacity-80"
              }`}
            >
              {mine
                ? `Sent with a ${message.timedSeconds}s timer`
                : `Tap to view · ${message.timedSeconds}s`}
            </span>
            {/* Download-before-open: the whole file is fetched locally before
                the server's clock starts, so a slow connection can never burn
                the viewing window on buffering. */}
            {timedDownloading && timedOpening ? (
              <TimedDownloadProgress loaded={timedOpening.loaded} total={timedOpening.total} />
            ) : (
              <span
                className={`mt-0.5 inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide ${
                  mine ? "text-out-meta" : "text-mist/75"
                }`}
              >
                <TimerIcon />
                <ClockText iso={createdAt} />
                {mine && <DeliveryMark status={status} onRetry={handleRetry} onTap={readByTap} />}
              </span>
            )}
          </button>
        </div>
      ) : message.attachments.length > 0 ? (
        <div className="flex flex-col">
          {isTimedMedia && message.timedOpenedAt ? (
            <span className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-danger/90">
              <TimerIcon />
              <TimedCountdown
                openedAt={message.timedOpenedAt}
                seconds={message.timedSeconds ?? 0}
                onExpired={onTimedExpired}
              />
            </span>
          ) : timedWaiting ? (
            <span className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-mist">
              <TimerIcon />
              {group ? "Timer starts when someone views it" : "Timer starts when they view it"}
            </span>
          ) : null}
          <MessageAttachments
            attachments={message.attachments}
            mine={mine}
            caption={message.content}
            timed={isTimedMedia}
          />
          {message.content ? (
            <>
              {/* Caption: the clock rides its last line, as in a text bubble. */}
              <p dir="auto" className="mc-chat-text msg-text mt-1 whitespace-pre-wrap break-words leading-snug text-inherit">
                <MessageText
                  text={message.content}
                  memberUsernames={memberUsernames}
                  onMention={onMention}
                  onHashtag={onHashtag}
                />
                <TimeRow
                  inline
                  mine={mine}
                  createdAt={createdAt}
                  editedAt={editedAt}
                  status={status}
                  onRetry={handleRetry}
                  onTap={readByTap}
                  viewCount={message.viewCount ?? null}
                />
              </p>
              {!deleted && !secret ? <LinkPreviewCards text={message.content} /> : null}
            </>
          ) : (
            <div className="mt-1 flex justify-end">
              <TimeRow
                mine={mine}
                createdAt={createdAt}
                editedAt={editedAt}
                status={status}
                onRetry={handleRetry}
                onTap={readByTap}
                viewCount={message.viewCount ?? null}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          {timedText ? (
            <span className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-danger/90">
              <TimerIcon />
              {message.timedOpenedAt ? (
                <TimedCountdown
                  openedAt={message.timedOpenedAt}
                  seconds={message.timedSeconds ?? 0}
                  onExpired={onTimedExpired}
                />
              ) : mine ? (
                <span className="text-mist">
                  {group ? "Timer starts when someone views it" : "Timer starts when they view it"}
                </span>
              ) : (
                <span className="text-mist"><Trans text={"Starting timer…"} /></span>
              )}
            </span>
          ) : null}
          {/*
            The time pill is the paragraph's last inline child (see `.msg-meta`
            in globals.css): it rides the last line of the text, so the bubble
            is exactly as wide as its words plus the clock, and one line tall
            when the message is. No whitespace may separate the text from the
            pill — the paragraph is `pre-wrap`, so a stray newline in the JSX
            would become a real one and push the pill down.
          */}
          {(() => {
            const jumbo =
              !deleted && !message.secretLocked && !parsedFx.effect && effectiveContent
                ? parseJumboMessage(effectiveContent)
                : { isJumbo: false, items: [] };
            if (jumbo.isJumbo) {
              /*
               * Jumbo size, in the language the rest of the app speaks (Tailwind's
               * scale): 1 emoji ≈ 72 px, 2 ≈ 56, 3 ≈ 44. These are the sizes the
               * animated Noto renders actually need — the previous 54/42/34 was
               * chosen for a text glyph and made the animated art look like a
               * sticker pasted inside a bubble.
               */
              const customPx = jumbo.items.length === 1 ? 72 : jumbo.items.length === 2 ? 56 : 44;
              return (
                <div className="flex flex-col items-end gap-0.5 py-0.5">
                  <div className="flex items-center gap-1.5 leading-none">
                    {jumbo.items.map((item, jIdx) => (
                      <JumboEmojiItem
                        key={jIdx}
                        token={item.kind === "custom" ? `:${item.value}:` : item.value}
                        isCustom={item.kind === "custom"}
                        shortcode={item.value}
                        customPx={customPx}
                      />
                    ))}
                  </div>
                  <TimeRow
                    mine={mine}
                    createdAt={createdAt}
                    editedAt={editedAt}
                    status={status}
                    showMark={!deleted}
                    onRetry={handleRetry}
                    onTap={readByTap}
                    viewCount={message.viewCount ?? null}
                  />
                </div>
              );
            }
            if (!deleted && parsedFx.effect === "ink" && !inkRevealed) {
              return (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setInkRevealed(true)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                      mine
                        ? "bg-white/15 text-white hover:bg-white/25"
                        : "bg-violet-500/15 text-violet-300 hover:bg-violet-500/25"
                    }`}
                  >
                    <SparklePrismIcon size={13} />
                    <span>Invisible Ink · Tap to reveal</span>
                  </button>
                  <div className="flex justify-end">
                    <TimeRow
                      mine={mine}
                      createdAt={createdAt}
                      editedAt={editedAt}
                      status={status}
                      showMark={!deleted}
                      onRetry={handleRetry}
                      onTap={readByTap}
                      viewCount={message.viewCount ?? null}
                    />
                  </div>
                </div>
              );
            }
            return (
              <>
                {!deleted && parsedFx.effect && (
                  <button
                    type="button"
                    onClick={() => {
                      if (parsedFx.effect === "ink") setInkRevealed(false);
                      else setFxReplayKey((k) => k + 1);
                    }}
                    className={`mb-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider ${
                      mine ? "bg-white/20 text-white" : "bg-accent/15 text-accent"
                    }`}
                  >
                    <SparklePrismIcon size={10} />
                    <span>{parsedFx.effect}</span>
                  </button>
                )}
                <p
                  dir="auto"
                  className={`mc-chat-text msg-text whitespace-pre-wrap break-words leading-snug ${
                    deleted ? "italic opacity-70" : ""
                  } ${
                    !deleted && parsedFx.effect === "loud"
                      ? "text-[16px] font-bold"
                      : !deleted && parsedFx.effect === "gentle"
                        ? "text-[13px] opacity-90"
                        : ""
                  }`}
                >
                  {deleted ? "" : (
                    /*
                     * 7.14 — a translated body replaces the text IN PLACE, with
                     * the original one tap away (the menu item toggles). It is
                     * marked so the reader is never in doubt: a small, quiet
                     * chip above the words saying which language they are
                     * reading, because an unlabelled replacement is a bubble
                     * that lies about what the sender wrote.
                     */
                    (translated ?? effectiveContent) ? (
                      <>
                        {translated ? (
                          <span
                            data-translated
                            className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide opacity-60"
                          >
                            <TranslateGlyph />
                            <Trans text="Translated" />
                          </span>
                        ) : null}
                        <MessageText
                          text={translated ?? effectiveContent ?? ""}
                          memberUsernames={memberUsernames}
                          onMention={onMention}
                          onHashtag={onHashtag}
                        />
                      </>
                    ) : message.secretLocked ? (
                    <span
                      data-secret-locked
                      className="italic opacity-75"
                      title="This message was encrypted for another device, or for keys this device no longer has."
                    >
                      {SECRET_LOCKED_LABEL}
                    </span>
                    ) : null
                  )}
                  <TimeRow
                    inline
                    mine={mine}
                    createdAt={createdAt}
                    editedAt={deleted ? null : editedAt}
                    status={status}
                    showMark={!deleted}
                    onRetry={handleRetry}
                    onTap={readByTap}
                    viewCount={message.viewCount ?? null}
                  />
                </p>
              </>
            );
          })()}
          {!deleted && !secret && effectiveContent && !(parsedFx.effect === "ink" && !inkRevealed) ? (
            <LinkPreviewCards text={effectiveContent} />
          ) : null}
        </>
      )}

      {message.reactions.length > 0 && (
        <div className="clear-both mt-1.5 flex flex-wrap gap-1">
          {message.reactions.map((r) => {
            const customDef = resolveCustomEmoji(r.emoji);
            return (
              <button
                key={r.emoji}
                onClick={(e) => onReact(message.id, r.emoji, e.shiftKey)}
                /*
                 * The count is tappable-to-see-who only by long-press: a plain
                 * tap already means "me too", which is the far more common
                 * intent on this control. Context menu covers the keyboard and
                 * desktop right-click path to the same roster.
                 */
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (onShowReactors) onShowReactors(message.id);
                }}
                onPointerDown={startRosterHold}
                onPointerUp={cancelRosterHold}
                onPointerLeave={cancelRosterHold}
                onPointerCancel={cancelRosterHold}
                title={
                  r.isSuper
                    ? `Super Reaction ${r.emoji} (Shift+click for Super)`
                    : `React ${r.emoji} (Shift+click for Super Reaction)`
                }
                className={`reaction-pill mc-pop mc-press ${r.reactedByMe ? "mine" : ""} ${
                  r.isSuper ? "mc-super-pill" : ""
                }`}
                aria-label={`React ${r.emoji}`}
              >
                {r.isSuper && <BoltZapIcon size={11} className="text-amber-300" />}
                {customDef ? (
                  <CustomEmojiInline shortcode={customDef.shortcode} size={15} />
                ) : (
                  <span className="emoji-text">{r.emoji}</span>
                )}
                {/* Remount on change: the hop is the arrival, not a state flag. */}
                <span key={r.count} className="pill-count pill-count-bump">
                  {r.count}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  // In selection mode the whole row becomes one big toggle and the hover
  // actions are suppressed — otherwise tapping a message to select it would
  // race with the reaction/more buttons sitting on top of it.
  if (selectable) {
    return (
      <div
        role="checkbox"
        aria-checked={selected}
        tabIndex={0}
        onClick={() => onToggleSelect(message.id)}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            onToggleSelect(message.id);
          }
        }}
        className={`relative inline-flex max-w-[82%] cursor-pointer items-end gap-2 rounded-2xl p-1 transition-colors sm:max-w-[70%] ${
          selected ? "bg-accent/15 ring-1 ring-accent/50" : "hover:bg-hover"
        }`}
      >
        <span
          aria-hidden
          className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center self-center rounded-full border transition-colors ${
            selected ? "border-accent bg-accent text-white" : "border-line text-transparent"
          }`}
        >
          <CheckMini />
        </span>
        <div className="pointer-events-none min-w-0">{bubble}</div>
      </div>
    );
  }

  return (
    <div className="group relative inline-flex max-w-[82%] items-end gap-1 sm:max-w-[70%] sm:gap-1.5">
      {mine ? (
        <>
          {actions}
          <div className="min-w-0">
            {bubble}
          </div>
        </>
      ) : (
        <>
          <div className="min-w-0">
            {bubble}
          </div>
          {actions}
        </>
      )}
    </div>
  );
});

/**
 * Message body with @mentions, #hashtags, links and inline formatting
 * (bold / italic / strikethrough / code / spoilers) rendered from one shared
 * tokenizer.
 *
 * Uses the same tokenizer the server uses to decide who gets a mention
 * notification, so what is highlighted and what actually pings can never
 * disagree. A mention is only clickable when that person is really in this
 * chat — otherwise "@someone" is just text, matching the server's rule.
 */
function JumboEmojiItem({
  token,
  isCustom,
  shortcode,
  customPx,
}: {
  token: string;
  isCustom: boolean;
  shortcode: string;
  customPx: number;
}) {
  const [packPreview, setPackPreview] = useState<CustomEmojiDef | null>(null);
  return (
    <>
      <InteractiveBurst
        emoji={token}
        onInspectCustom={(def) => setPackPreview(def)}
      >
        {isCustom ? (
          <CustomEmojiInline shortcode={shortcode} size={customPx} jumbo />
        ) : (
          /*
           * A jumbo unicode emoji renders as a real animation, not a text glyph.
           * This is the change that makes an emoji-only message look like
           * Telegram rather than like a very large letter.
           */
          <AnimatedEmoji emoji={token} size={customPx} jumbo />
        )}
      </InteractiveBurst>
      {packPreview && (
        <AddPackPopover
          emoji={packPreview}
          onClose={() => setPackPreview(null)}
        />
      )}
    </>
  );
}

export function MessageText({
  text,
  memberUsernames,
  onMention,
  onHashtag,
}: {
  text: string;
  memberUsernames: Set<string>;
  onMention: (username: string) => void;
  onHashtag: (tag: string) => void;
}) {
  const [packPreview, setPackPreview] = useState<CustomEmojiDef | null>(null);
  const hasBlocks = text.includes("```") || /(?:^|\n)>\s/.test(text);
  const tokens = useMemo(
    () => (hasBlocks ? [] : tokenizeMessage(text)),
    [text, hasBlocks]
  );
  const onInspectCustomEmoji = useCallback((def: CustomEmojiDef) => {
    setPackPreview(def);
  }, []);
  return (
    <>
      {!hasBlocks ? (
        renderEntities(tokens, {
          memberUsernames,
          onMention,
          onHashtag,
          onInspectCustomEmoji,
        })
      ) : (
        <RichBlockMessage
          text={text}
          ctx={{ memberUsernames, onMention, onHashtag, onInspectCustomEmoji }}
        />
      )}
      {packPreview && (
        <AddPackPopover
          emoji={packPreview}
          onClose={() => setPackPreview(null)}
        />
      )}
    </>
  );
}

function CodeBlockSegment({
  lang,
  code,
}: {
  lang: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    try {
      void navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  return (
    <div
      className="my-1.5 overflow-hidden rounded-xl border border-line/70 bg-black/35 text-start font-mono text-xs"
      data-code-block=""
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/5 px-2.5 py-1 text-[10px] text-mist">
        <span className="font-bold uppercase tracking-wider">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={copy}
          className="rounded px-1.5 py-0.5 font-semibold text-accent hover:bg-white/10"
        >
          {copied ? "✓ Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function RichBlockMessage({
  text,
  ctx,
}: {
  text: string;
  ctx: RenderCtx;
}) {
  // Split fenced ```lang\n...\n``` blocks first, then render `> ` blockquotes inside text segments
  const parts = useMemo(() => {
    const out: Array<
      | { kind: "fenced"; lang: string; code: string }
      | { kind: "prose"; value: string }
    > = [];
    const fenceRe = /```([a-zA-Z0-9_+-]{0,20})\n?([\s\S]*?)```/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = fenceRe.exec(text)) !== null) {
      if (m.index > last) {
        out.push({ kind: "prose", value: text.slice(last, m.index) });
      }
      out.push({
        kind: "fenced",
        lang: m[1] ?? "",
        code: (m[2] ?? "").replace(/\n$/, ""),
      });
      last = m.index + m[0].length;
    }
    if (last < text.length) {
      out.push({ kind: "prose", value: text.slice(last) });
    }
    return out;
  }, [text]);

  return (
    <>
      {parts.map((part, idx) => {
        if (part.kind === "fenced") {
          return <CodeBlockSegment key={idx} lang={part.lang} code={part.code} />;
        }
        const lines = part.value.split("\n");
        return (
          <React.Fragment key={idx}>
            {lines.map((line, lIdx) => {
              if (line.startsWith("> ")) {
                const inner = tokenizeMessage(line.slice(2));
                return (
                  <blockquote
                    key={lIdx}
                    className="my-1 border-s-2 border-accent/80 bg-hover/40 py-0.5 ps-2.5 italic text-ink/90"
                  >
                    {renderEntities(inner, ctx)}
                  </blockquote>
                );
              }
              const inline = tokenizeMessage(line);
              return (
                <React.Fragment key={lIdx}>
                  {renderEntities(inline, ctx)}
                  {lIdx < lines.length - 1 ? "\n" : null}
                </React.Fragment>
              );
            })}
          </React.Fragment>
        );
      })}
    </>
  );
}

/** Context handed to the recursive renderer so formatting can re-render inner text. */
type RenderCtx = {
  memberUsernames: Set<string>;
  onMention: (username: string) => void;
  onHashtag: (tag: string) => void;
  onInspectCustomEmoji?: (def: CustomEmojiDef) => void;
};

/** Render entity tokens, recursing into formatting spans' inner text. */
function renderEntities(tokens: ReturnType<typeof tokenizeMessage>, ctx: RenderCtx): React.ReactNode {
  return tokens.map((token, i) => {
    if (token.kind === "mention" && ctx.memberUsernames.has(token.username)) {
      return (
        <button
          key={i}
          type="button"
          onClick={() => ctx.onMention(token.username)}
          className="font-semibold text-accent underline-offset-2 hover:underline"
        >
          {token.value}
        </button>
      );
    }
    if (token.kind === "hashtag") {
      return (
        <button
          key={i}
          type="button"
          onClick={() => ctx.onHashtag(token.tag)}
          className="font-semibold text-accent underline-offset-2 hover:underline"
        >
          {token.value}
        </button>
      );
    }
    if (token.kind === "link") {
      // Only http(s) targets reach here as a `link` token — lib/message-entities
      // is what decides that, and a dangerous scheme arrives as plain text with
      // no href to hang markup off. `ugc` tells crawlers this was written by a
      // user, and `noreferrer` keeps the chat URL out of the destination's logs.
      return (
        <a
          key={i}
          href={token.url}
          target="_blank"
          rel="noopener noreferrer nofollow ugc"
          referrerPolicy="no-referrer"
          title={token.url}
          className="font-medium text-accent underline underline-offset-2 break-all hover:opacity-80"
        >
          {token.value}
        </a>
      );
    }
    if (token.kind === "bold") {
      return <strong key={i}>{renderEntities(token.inner, ctx)}</strong>;
    }
    if (token.kind === "italic") {
      return <em key={i}>{renderEntities(token.inner, ctx)}</em>;
    }
    if (token.kind === "strike") {
      return <s key={i}>{renderEntities(token.inner, ctx)}</s>;
    }
    if (token.kind === "code") {
      return (
        <code
          key={i}
          className="rounded bg-hover-2 px-1 py-0.5 font-mono text-[0.92em] text-ink"
        >
          {renderEntities(token.inner, ctx)}
        </code>
      );
    }
    if (token.kind === "spoiler") {
      return <Spoiler key={i} inner={token.inner} ctx={ctx} />;
    }
    const parts = splitCustomEmojis(token.value);
    if (parts.length === 1 && parts[0]?.kind === "text") {
      return <React.Fragment key={i}>{token.value}</React.Fragment>;
    }
    return (
      <React.Fragment key={i}>
        {parts.map((p, pIdx) =>
          p.kind === "emoji" ? (
            <CustomEmojiInline
              key={pIdx}
              shortcode={p.emoji.shortcode}
              size={19}
              onInspect={ctx.onInspectCustomEmoji}
            />
          ) : (
            <React.Fragment key={pIdx}>{p.value}</React.Fragment>
          )
        )}
      </React.Fragment>
    );
  });
}

/**
 * A tap-to-reveal span. Hidden text is blurred and selectable-looking until the
 * reader taps it; the hidden content never reaches the chat-list preview, push
 * previews or search-result text (see `plainTextOf`), so a spoiler cannot leak
 * through a surface without the reveal interaction.
 */
function Spoiler({ inner, ctx }: { inner: ReturnType<typeof tokenizeMessage>; ctx: RenderCtx }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setRevealed((v) => !v)}
      className={`rounded px-1 transition-colors ${
        revealed ? "bg-hover text-ink" : "bg-mist/40 text-transparent select-none blur-[3px]"
      }`}
      aria-pressed={revealed}
      title={revealed ? "Tap to hide" : "Spoiler — tap to reveal"}
    >
      {renderEntities(inner, ctx)}
    </button>
  );
}

/** A small circular action button with the corner-tails. */
function BubbleAction({
  label,
  children,
  active,
  onTriggerClick,
  triggerFor,
  kind,
}: {
  label: string;
  children: React.ReactNode;
  active?: boolean;
  onTriggerClick: (messageId: string) => void;
  triggerFor: string;
  kind: "react" | "more";
}) {
  const idKey = kind === "react" ? "react" : "more";
  return (
    <button
      data-react-trigger={idKey === "react" ? triggerFor : undefined}
      data-more-trigger={idKey === "more" ? triggerFor : undefined}
      onClick={() => onTriggerClick(triggerFor)}
      aria-label={label}
      title={label}
      className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
        active
          ? "bg-pressed text-accent"
          : "text-mist hover:bg-hover-2 hover:text-ink active:bg-pressed"
      }`}
    >
      {children}
    </button>
  );
}

export function MenuGroup({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-0.5">{children}</div>;
}

export function MenuItem({
  children,
  danger = false,
  icon,
  onClick,
}: {
  children: React.ReactNode;
  danger?: boolean;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm transition-colors hover:bg-hover-2 ${
        danger ? "text-danger" : "text-ink"
      }`}
    >
      {icon && <span className="shrink-0 opacity-80">{icon}</span>}
      <span className="whitespace-nowrap">{children}</span>
    </button>
  );
}

/** What stands in for a secret message this device cannot open. */
export const SECRET_LOCKED_LABEL = "🔒 Can't be opened on this device";

export function previewText(message: {
  content?: string | null;
  secretLocked?: boolean;
  type?: string | null;
  attachments?: MessageRow["attachments"] | null;
  deletedAt?: string | null;
  metadata?: unknown;
  musicLabel?: string | null;
  gameLabel?: string | null;
} | null): string {
  if (!message) return "";
  if (message.deletedAt) return "Message";
  // Before anything reads `content`: a locked row has none, and "Message" or the
  // attachment's name would hide that there are words here that cannot be shown.
  if (message.secretLocked) return SECRET_LOCKED_LABEL;
  // A poll's text IS its question, so the meaningful preview is the question with
  // a marker saying what kind of row it came from.
  if (message.type === "poll" && message.content) return `📊 ${message.content}`;
  // A game card carries no text of its own; the server's snapshot label ("Tic-
  // tac-toe") is the preview, so a quote or chat-list line says what was asked.
  if (message.type === "game") {
    const ref = gameRefFromMessage({ type: "game", metadata: message.metadata });
    return `🎮 ${ref?.label ?? message.gameLabel ?? "Game"}`;
  }
  if (message.content) return message.content;
  if (message.type === "music") {
    if (message.musicLabel) return `🎵 ${message.musicLabel}`;
    const share = musicFromMessage({ type: "music", metadata: message.metadata });
    if (share) return `🎵 ${musicLabel(share)}`;
    return "🎵 Music";
  }
  const first = message.attachments?.[0];
  if (first) return attachmentLabel(first);
  if (message.type && message.type !== "text") return message.type;
  return "Message";
}

export function senderLabel(sender: { senderName: string | null; senderUsername: string | null }): string {
  return sender.senderName || (sender.senderUsername ? `@${sender.senderUsername}` : "Message");
}

/**
 * Deterministic accent colour for a sender's name in a group.
 *
 * Resolved through CSS variables (`--mc-peer-1…10` in globals.css) so the
 * palette can differ per theme: the dark theme's vivid pastels would be
 * unreadable on a white bubble, so day mode swaps in Telegram's light-theme
 * peer colours without this component knowing which theme is active.
 */
const PEER_PALETTE_SIZE = 10;
function senderNameColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `var(--mc-peer-${(h % PEER_PALETTE_SIZE) + 1})`;
}

/**
 * "10:20" for a bubble's clock.
 *
 * `toLocaleTimeString` builds a fresh Intl.DateTimeFormat on every call, and
 * that constructor is one of the slowest things a render can do (locale data
 * lookup, pattern resolution). Every bubble on screen calls this on every
 * render, so it showed up near the top of the profile while typing. One shared
 * formatter and a small memo keyed by the ISO string make it a Map lookup.
 */
/**
 * The clock string, pinned LTR. Inside a Persian bubble the paragraph is RTL,
 * and "10:35 AM" is two runs (digits, letters) that the bidi algorithm lays
 * out right-to-left as "AM 10:35"; `dir="ltr"` isolates it so the time reads
 * the same in every message.
 */
export function ClockText({ iso }: { iso: string }) {
  const fmt = useFormat();
  return <span dir="ltr">{formatTime(iso, fmt.language)}</span>;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const timeCache = new Map<string, string>();
export function formatTime(iso: string, language: UiLanguage = "en"): string {
  const key = `${language}|${iso}`;
  const hit = timeCache.get(key);
  if (hit !== undefined) return hit;
  let timeFormatter = timeFormatters.get(language);
  if (!timeFormatter) {
    timeFormatter = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit" });
    timeFormatters.set(language, timeFormatter);
  }
  const out = timeFormatter.format(new Date(iso));
  if (timeCache.size > 4000) timeCache.clear();
  timeCache.set(key, out);
  return out;
}

/** Compact timestamp used below media attachments. */
export type DeliveryStatus = "pending" | "failed" | "sent" | "read";

export function TimeRow({
  mine,
  createdAt,
  editedAt,
  status = "sent",
  onRetry,
  onTap,
  viewCount = null,
  inline = false,
  showMark = true,
}: {
  mine: boolean;
  createdAt: string;
  editedAt: string | null;
  status?: DeliveryStatus;
  onRetry?: () => void;
  /** Opens "who has seen this"; group chats, own messages only. */
  onTap?: () => void;
  /** Channel posts only; null elsewhere. */
  viewCount?: number | null;
  /**
   * Render as the floating pill that rides the last line of a text paragraph
   * (`.msg-meta`) instead of a stand-alone row. Only valid as the last child
   * of a `.msg-text` paragraph.
   */
  inline?: boolean;
  /** False hides the delivery tick (a deleted message has nothing to deliver). */
  showMark?: boolean;
}) {
  /*
   * Delivery flips happen silently: the tick changes shape in place and a
   * screen reader hears nothing. Announce MY message settling — but only on a
   * live transition, never on mount, so loading a thread does not read out
   * its whole history.
   */
  const announced = useRef(status);
  const localize = usePersianText();
  useEffect(() => {
    const prev = announced.current;
    announced.current = status;
    if (prev === status || !mine) return;
    if (status === "failed") announce(localize("Still unsent"));
    else if (status === "sent" && prev === "pending") announce(localize("Sent"));
  }, [status, mine, localize]);
  return (
    <span
      className={`${
        inline
          ? "msg-meta"
          : "inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide"
      } ${mine ? "text-out-meta" : "text-mist/75"}`}
    >
      {viewCount !== null && viewCount > 0 ? (
        <span className="inline-flex items-center gap-0.5" title={`${viewCount} views`}>
          <EyeGlyph />
          {formatViews(viewCount)}
        </span>
      ) : null}
      <ClockText iso={createdAt} />
      {mine && showMark && <DeliveryMark status={status} onRetry={onRetry} onTap={onTap} />}
      {editedAt ? <em className="not-italic opacity-70"><PersianText text={"· edited"} /></em> : null}
    </span>
  );
}

/**
 * Delivery mark for your own bubbles: a clock while the request is in flight
 * (optimistic rows appear instantly), a tappable warning if it failed, and the
 * usual check once the server has the message.
 */
export function DeliveryMark({ status, onRetry, onTap }: { status: DeliveryStatus; onRetry?: () => void; onTap?: () => void }) {
  const translateStaticLabel = usePersianText();
  if (status === "pending") {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="animate-pulse opacity-70">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <button
        type="button"
        onClick={onRetry}
        title={translateStaticLabel("Not sent — tap to retry")}
        aria-label={translateStaticLabel("Message failed to send, tap to retry")}
        className="text-current"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5M12 16.5v.01" />
        </svg>
      </button>
    );
  }
  // Ticks are the only indication of delivery state, so they must be readable
  // by a screen reader rather than being purely decorative glyphs.
  const glyph =
    status === "read" ? (
      <span role="img" aria-label={translateStaticLabel("Seen")}>
        <DoubleCheck />
      </span>
    ) : (
      <span role="img" aria-label={translateStaticLabel("Sent")}>
        <Check />
      </span>
    );

  /* In a group the tick on your own message doubles as the door to "who has
     seen this". The tick is already where people look for that answer, so
     that is where the answer lives — no extra chrome on every bubble. onTap
     is only ever passed in that one case, so DMs and other people's messages
     get the plain, untappable glyph they had before. */
  if (!onTap) return glyph;

  return (
    <button
      type="button"
      onClick={onTap}
      title={translateStaticLabel("Who has seen this")}
      aria-label={translateStaticLabel("Who has seen this")}
      className="-m-1 rounded-md p-1 text-current transition-colors hover:text-accent active:text-accent"
    >
      {glyph}
    </button>
  );
}

/**
 * Live countdown for a revealed timed message. Ticks every 250ms so it never
 * visibly skips a second, and calls onExpired once — exactly when it hits zero.
 * The actual removal is the server's job (its sweep deletes the row + bytes on
 * the next read); this component just reports the deadline.
 */
function TimedCountdown({
  openedAt,
  seconds,
  onExpired,
}: {
  openedAt: string;
  seconds: number;
  onExpired?: () => void;
}) {
  const expiresAt = useMemo(
    () => new Date(openedAt).getTime() + seconds * 1000,
    [openedAt, seconds]
  );
  const [remaining, setRemaining] = useState<number>(() =>
    Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  );
  const fired = useRef(false);

  useEffect(() => {
    const tick = () => {
      const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0 && !fired.current) {
        fired.current = true;
        onExpired?.();
      }
    };
    tick();
    /*
     * 1 Hz, not 4 Hz.
     *
     * This used to run every 250 ms to keep a countdown that is displayed in
     * whole seconds — four renders and four Date.now() reads per second, per
     * timed message on screen, to move a number once. One second is the only
     * frequency at which the output can change.
     */
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt, onExpired]);

  return (
    <span className="tabular-nums" data-timed-countdown="">
      {remaining}s
    </span>
  );
}

/**
 * Live download progress inside a sealed timed tile. The countdown has NOT
 * started yet — that is the point of the flow: bytes first, clock second.
 */
function TimedDownloadProgress({ loaded, total }: { loaded: number; total: number | null }) {
  const fraction = total && total > 0 ? Math.min(1, loaded / total) : null;
  const label =
    fraction === null
      ? "Downloading…"
      : `Downloading… ${Math.round(fraction * 100)}%`;
  return (
    <span data-timed-download="" className="mt-0.5 flex w-full max-w-[200px] flex-col items-center gap-1">
      <span className="text-[11px] font-semibold tabular-nums text-accent" role="status">
        {label}
      </span>
      <span className="block h-1 w-full overflow-hidden rounded-full bg-black/15">
        <span
          className={`block h-full rounded-full bg-accent ${fraction === null ? "w-2/5 animate-pulse" : ""}`}
          style={fraction === null ? undefined : { width: `${Math.max(6, fraction * 100)}%` }}
        />
      </span>
      <span className="text-[10px] font-medium text-mist/70">
        <Trans text={"The timer starts when it's ready"} />
      </span>
    </span>
  );
}

function CameraMini() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

function VideoMini() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="6" width="13" height="12" rx="2" />
      <path d="m15 11 7-4v10l-7-4" />
    </svg>
  );
}

/** 11 px translate mark for the "Translated" chip on a bubble. */
function TranslateGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 5.5h8M7.5 3.8v1.7M10 5.5c0 3.2-2.4 6.1-5.8 7.3" />
      <path d="M4.6 9.2c1.2 2 3.1 3.5 5.4 4.3" />
      <path d="M13.2 20.2 17 10.6l3.8 9.6M14.5 17h5" />
    </svg>
  );
}
