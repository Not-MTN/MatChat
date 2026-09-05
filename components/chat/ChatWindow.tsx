"use client";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { attachmentLabel, chatTitle, isTempId, lastSeenText } from "@/lib/chat-format";
import { tokenizeMessage } from "@/lib/message-entities";
import { useTypingIndicator, useTypingSignal, type TypingPerson } from "@/lib/use-typing";
import {
  useDeleteMessage,
  useDiscardMessage,
  useEditMessage,
  useChannelDetail,
  useGroupDetail,
  useLoadMessageContext,
  useMarkChatRead,
  useRecordViews,
  useMe,
  usePinnedMessage,
  useMessages,
  usePinMessage,
  useRestoreMessage,
  useSendMessage,
  useToggleReaction,
  type SenderInfo,
} from "@/lib/chat-queries";
import {
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGES_PER_PAGE,
  maxBytesFor,
} from "@/lib/constants";
import { QUICK_REACTIONS } from "@/lib/emoji-data";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";
import { ForwardModal } from "@/components/chat/ForwardModal";
import { Popover, type RectLike, type XAlign } from "./Popover";
import { EmojiPickerPanel } from "./EmojiPicker";
import { MessageAttachments } from "./MessageMedia";
import { RecorderBar, type RecordingMode } from "./RecorderBar";
import { usePrefs } from "@/components/providers";
import {
  compressImage,
  fetchUploadLimits,
  formatBytes,
  formatLimit,
  probeFile,
  uploadFile,
  type UploadKind,
  type UploadMeta,
} from "./uploads";

/** What is currently being uploaded, shown as a progress strip in the composer. */
interface MediaProgress {
  label: string;
  index: number;
  total: number;
  /** 0..1 of the current file. */
  fraction: number;
}

/** "typing…" / "Ana is typing…" / "Ana and 2 others are typing…" */
function typingLabel(people: TypingPerson[], chatType: string): string {
  if (people.length === 0) return "";
  // A DM has only one possible typist, so naming them adds nothing.
  if (chatType === "direct") return "typing…";
  if (people.length === 1) return `${people[0].name} is typing…`;
  if (people.length === 2) return `${people[0].name} and ${people[1].name} are typing…`;
  return `${people[0].name} and ${people.length - 1} others are typing…`;
}

/** Best subtitle for the chat header: presence, a last-seen line, or member/subscriber counts. */
function headerSubtitle(chat: ChatSummary | null): { text: string; online: boolean } | null {
  if (chat?.type === "channel") {
    const n = chat.memberCount ?? 0;
    return { text: `${n} ${n === 1 ? "subscriber" : "subscribers"}`, online: false };
  }
  if (chat?.type === "group") {
    const n = chat.memberCount ?? 0;
    return { text: `${n} ${n === 1 ? "member" : "members"}`, online: false };
  }
  if (!chat?.peer) return null;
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
  onOpenMemberProfile,
  onSearch,
}: {
  chatId: string;
  chat: ChatSummary | null;
  currentUserId?: string;
  onBack?: () => void;
  onOpenProfile?: () => void;
  /** Open the profile of a specific person (tapping an @mention in a group). */
  onOpenMemberProfile?: (userId: string) => void;
  /** Put a term into the app's search box (tapping a #hashtag). */
  onSearch?: (term: string) => void;
}) {
  const {
    data: messages = [],
    isLoading,
    isError,
    error,
    loadOlder,
    hasMoreOlder,
  } = useMessages(chatId);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Scroll position captured before older rows are prepended. */
  const pendingAnchor = useRef<{ height: number; top: number } | null>(null);
  const { data: me } = useMe();
  const { prefs } = usePrefs();

  // Who optimistic (not-yet-sent) rows belong to, so they render on your side of
  // the thread immediately instead of appearing incoming for a moment.
  const sender = useMemo<SenderInfo | null>(() => {
    const id = me?.id ?? currentUserId ?? null;
    if (!id) return null;
    return {
      id,
      username: me?.username ?? null,
      name: me?.displayName || me?.name || null,
      image: me?.image ?? null,
    };
  }, [me, currentUserId]);

  const sendMessage = useSendMessage(chatId, sender);
  const editMessage = useEditMessage(chatId);
  const deleteMessage = useDeleteMessage(chatId);
  const discardMessage = useDiscardMessage(chatId);
  const restoreMessage = useRestoreMessage(chatId);
  const toggleReaction = useToggleReaction(chatId);
  const pinMessage = usePinMessage(chatId);
  const markRead = useMarkChatRead();
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const emojiBtnRef = useRef<HTMLButtonElement>(null);
  const attachBtnRef = useRef<HTMLButtonElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const musicInputRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState("");

  // Typing: who else is typing here, and how we announce our own keystrokes.
  const typingPeople = useTypingIndicator(chatId);
  const { onKeystroke, stopTyping } = useTypingSignal(chatId);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachAnchor, setAttachAnchor] = useState<RectLike | null>(null);
  const [recording, setRecording] = useState<RecordingMode | null>(null);
  const [mediaProgress, setMediaProgress] = useState<MediaProgress | null>(null);
  const sendingMedia = mediaProgress !== null;
  const [replyTo, setReplyTo] = useState<MessageRow | null>(null);
  const [editing, setEditing] = useState<MessageRow | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  /** Ids of messages ticked for a bulk action; empty set = normal mode. */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  /** Messages queued for the "forward to…" picker. */
  const [forwarding, setForwarding] = useState<MessageRow[] | null>(null);
  /** Index of the highlighted row in the @mention autocomplete. */
  const [mentionIndex, setMentionIndex] = useState(0);
  /** Files picked but not yet sent, awaiting an optional caption. */
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null);
  const [pendingKind, setPendingKind] = useState<UploadKind | undefined>(undefined);
  const [pendingCaption, setPendingCaption] = useState("");
  /** True while a file is being dragged over the thread. */
  const [dragging, setDragging] = useState(false);

  // ── popovers (portal-rendered & viewport-clamped) ─────────────────────────
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiAnchor, setEmojiAnchor] = useState<RectLike | null>(null);

  const [reactionFor, setReactionFor] = useState<string | null>(null);
  const [reactionAnchor, setReactionAnchor] = useState<RectLike | null>(null);
  const [reactionAlign, setReactionAlign] = useState<XAlign>("start");
  const reactionTriggerRef = useRef<HTMLElement | null>(null);

  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<RectLike | null>(null);
  const [moreAlign, setMoreAlign] = useState<XAlign>("start");
  const moreTriggerRef = useRef<HTMLElement | null>(null);

  const title = chat ? chatTitle(chat) : "Chat";
  const baseSubtitle = headerSubtitle(chat);
  // "typing…" replaces presence while it lasts — it is strictly newer news.
  const subtitle: { text: string; online: boolean } | null = typingPeople.length
    ? { text: typingLabel(typingPeople, chat?.type ?? "direct"), online: true }
    : baseSubtitle;
  const hasVisibleMessages = messages.some((message) => !message.deletedAt);

  // Mentions only resolve against real members, matching the server's rule.
  // DMs need no roster: the two usernames present are the only ones possible,
  // and asking the groups API about a DM would 404.
  const isGroupish = chat?.type === "group" || chat?.type === "channel";
  const isChannel = chat?.type === "channel";
  const { data: groupDetail } = useGroupDetail(isChannel ? null : isGroupish ? chatId : null);
  // Channels have their own detail endpoint; the groups one 404s for them.
  const { data: channelDetail } = useChannelDetail(isChannel ? chatId : null);

  // In a broadcast channel the owner and admins post; subscribers read/react.
  // Owner AND admins may broadcast; everyone else reads. Falls back to the
  // owner check until the roster loads, which keeps the composer hidden rather
  // than briefly offering a send that the server would reject.
  const myChannelRole = channelDetail?.myRole ?? null;
  const readOnlyChannel =
    chat?.type === "channel" &&
    (myChannelRole
      ? myChannelRole !== "owner" && myChannelRole !== "admin"
      : chat.createdBy !== currentUserId);
  // Anyone who may post can pin a message (any member of a group, channel owner).
  const canPin = !!chat && !readOnlyChannel;

  const { data: pinnedMessage } = usePinnedMessage(chatId);
  const loadMessageContext = useLoadMessageContext(chatId);

  const peerUsername = chat?.peer?.username ?? null;
  const myUsername = me?.username ?? null;
  const groupMembers = (groupDetail ?? channelDetail)?.members;
  const memberUsernames = useMemo(() => {
    const names = new Set<string>();
    if (groupMembers) {
      for (const m of groupMembers) names.add(m.username.toLowerCase());
    }
    if (peerUsername) names.add(peerUsername.toLowerCase());
    if (myUsername) names.add(myUsername.toLowerCase());
    return names;
  }, [groupMembers, peerUsername, myUsername]);

  /**
   * The partial "@word" immediately before the caret, if the composer is in a
   * position where a mention makes sense. Anchoring to the END of the draft
   * keeps this simple and predictable; mid-text mentions still work by typing
   * the username out.
   */
  const mentionQuery = useMemo(() => {
    if (!isGroupish) return null;
    const match = /(?:^|\s)@([a-zA-Z0-9_]*)$/.exec(draft);
    return match ? match[1].toLowerCase() : null;
  }, [draft, isGroupish]);

  const mentionSuggestions = useMemo(() => {
    if (mentionQuery === null || !groupMembers) return [];
    return groupMembers
      .filter((m) => m.userId !== currentUserId)
      .filter((m) => m.username.toLowerCase().startsWith(mentionQuery))
      .slice(0, 6);
  }, [mentionQuery, groupMembers, currentUserId]);

  const applyMention = useCallback(
    (username: string) => {
      setDraft((prev) => prev.replace(/@([a-zA-Z0-9_]*)$/, `@${username} `));
      setMentionIndex(0);
      inputRef.current?.focus();
    },
    []
  );

  const selectable = selectedIds.size > 0;
  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(m.id)),
    [messages, selectedIds]
  );

  const toggleSelect = useCallback((messageId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // Leaving the conversation must not carry a selection into the next one.
  const [selectionChatId, setSelectionChatId] = useState(chatId);
  if (selectionChatId !== chatId) {
    setSelectionChatId(chatId);
    if (selectedIds.size > 0) setSelectedIds(new Set());
  }

  const stickToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Auto-scroll on load and when a new message arrives, but only if the user
  // hasn't scrolled up to read history.
  useEffect(() => {
    if (atBottom) stickToBottom();
  }, [messages.length, stickToBottom, atBottom]);

  /**
   * Mark the thread read — but only when it is genuinely being looked at.
   *
   * "Open" is not the same as "read": a chat left open in a background tab, or
   * scrolled up in history while new messages land below, has not been seen. So
   * this requires the tab to be visible AND the view to be at the bottom, and
   * it marks up to the newest message actually rendered rather than to
   * wall-clock now (which would silently swallow anything that arrived between
   * the last render and the request).
   *
   * `markedUpTo` keeps the request from firing on every poll: it only re-marks
   * when a genuinely newer message has been seen.
   */
  const markedUpTo = useRef<string | null>(null);
  const markReadMutate = markRead.mutate;

  useEffect(() => {
    markedUpTo.current = null;
  }, [chatId]);

  useEffect(() => {
    if (!chatId || !atBottom) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    // Newest non-optimistic message: a temp row has no server timestamp to
    // anchor the marker to.
    let newest: MessageRow | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (!isTempId(messages[i].id)) {
        newest = messages[i];
        break;
      }
    }
    if (!newest) return;
    if (markedUpTo.current && markedUpTo.current >= newest.createdAt) return;

    markedUpTo.current = newest.createdAt;
    markReadMutate({ chatId, readAt: newest.createdAt });
  }, [chatId, atBottom, messages, markReadMutate]);

  /**
   * Channel posts additionally report a view, which is what lets the author see
   * how many people read each broadcast. Mirrors the read-marking rule above:
   * only while the tab is visible, and `viewedIds` stops the same posts being
   * re-reported on every poll. Failures are ignored by the hook — a missed view
   * is not worth interrupting the reader for.
   */
  const viewedIds = useRef<Set<string>>(new Set());
  const recordViews = useRecordViews(chatId);
  const recordViewsMutate = recordViews.mutate;

  useEffect(() => {
    viewedIds.current = new Set();
  }, [chatId]);

  useEffect(() => {
    if (!chatId || chat?.type !== "channel") return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    const seen = viewedIds.current;
    const fresh = messages
      .filter((m) => !isTempId(m.id) && !m.deletedAt && !seen.has(m.id))
      .map((m) => m.id);
    if (fresh.length === 0) return;

    for (const id of fresh) seen.add(id);
    recordViewsMutate(fresh.slice(0, MAX_MESSAGES_PER_PAGE));
  }, [chatId, chat?.type, messages, recordViewsMutate]);

  // Returning to the tab with the thread already at the bottom counts as
  // reading it, so re-run the check when visibility changes.
  const [, forceVisibilityCheck] = useState(0);
  useEffect(() => {
    const onVisible = () => forceVisibilityCheck((n) => n + 1);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  const closeAllPopovers = useCallback(() => {
    setEmojiOpen(false);
    setEmojiAnchor(null);
    setReactionFor(null);
    setReactionAnchor(null);
    setMoreFor(null);
    setMoreAnchor(null);
    setAttachOpen(false);
    setAttachAnchor(null);
  }, []);

  const toggleAttach = () => {
    if (attachOpen) {
      closeAllPopovers();
      return;
    }
    const btn = attachBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    setAttachAnchor({ top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    setAttachOpen(true);
    setEmojiOpen(false);
    setMoreFor(null);
    setReactionFor(null);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeAllPopovers();
      setHighlightedMessageId(null);
      setReplyTo(null);
      setEditing(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeAllPopovers]);

  /**
   * Pull in older history when the user scrolls near the top, keeping their
   * place.
   *
   * Prepending rows grows the scroll container upwards, which would otherwise
   * yank the viewport away from whatever the reader was looking at. Capturing
   * scrollHeight before the update and restoring the delta afterwards pins the
   * content visually still — the standard fix, and the reason this cannot live
   * in the data layer.
   */
  const fetchOlder = useCallback(async () => {
    const el = scrollRef.current;
    if (!el || loadingOlder || !hasMoreOlder) return;

    pendingAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setLoadingOlder(true);
    try {
      const added = await loadOlder();
      if (added === 0) pendingAnchor.current = null;
    } finally {
      setLoadingOlder(false);
    }
  }, [loadOlder, loadingOlder, hasMoreOlder]);

  /**
   * Restore the anchor in a layout effect rather than a rAF: this runs after
   * React has committed the prepended rows but before the browser paints, so
   * the jump is never visible.
   */
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    pendingAnchor.current = null;
    el.scrollTop = el.scrollHeight - anchor.height + anchor.top;
  }, [messages]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAtBottom((prev) => (prev === near ? prev : near));
    // Start fetching a screen early so history is usually already there.
    if (el.scrollTop < 240) void fetchOlder();
  }, [fetchOlder]);

  /** Resolve a live rectangle for an element inside the message thread. */
  const rectOf = useCallback((selector: string): RectLike | null => {
    const el = scrollRef.current?.querySelector<HTMLElement>(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, []);

  const toggleEmoji = () => {
    if (emojiOpen) {
      closeAllPopovers();
      return;
    }
    const btn = emojiBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    setEmojiAnchor({ top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    setEmojiOpen(true);
    setMoreFor(null);
    setReactionFor(null);
  };

  // Read-current refs so the popover handlers below can stay referentially
  // stable (the memoized message list is compared against them). Synced in an
  // effect — writing a ref during render is not safe in concurrent React.
  const reactionForRef = useRef<string | null>(null);
  const moreForRef = useRef<string | null>(null);
  useEffect(() => {
    reactionForRef.current = reactionFor;
    moreForRef.current = moreFor;
  }, [reactionFor, moreFor]);

  const openReaction = useCallback((messageId: string) => {
    if (reactionForRef.current === messageId) {
      setReactionFor(null);
      setReactionAnchor(null);
      return;
    }
    setMoreFor(null);
    setMoreAnchor(null);
    const anchor = rectOf(`[data-react-trigger="${messageId}"]`);
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-react-trigger="${messageId}"]`);
    if (!anchor || !el) return;
    const r = el.getBoundingClientRect();
    reactionTriggerRef.current = el;
    setReactionAlign(r.left + r.width / 2 > window.innerWidth / 2 ? "end" : "start");
    setReactionAnchor(anchor);
    setReactionFor(messageId);
  }, [rectOf]);

  const openMore = useCallback((messageId: string) => {
    if (moreForRef.current === messageId) {
      setMoreFor(null);
      setMoreAnchor(null);
      return;
    }
    setReactionFor(null);
    setReactionAnchor(null);
    const anchor = rectOf(`[data-more-trigger="${messageId}"]`);
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-more-trigger="${messageId}"]`);
    if (!anchor || !el) return;
    const r = el.getBoundingClientRect();
    moreTriggerRef.current = el;
    setMoreAlign(r.left + r.width / 2 > window.innerWidth / 2 ? "end" : "start");
    setMoreAnchor(anchor);
    setMoreFor(messageId);
  }, [rectOf]);

  const submit = () => {
    const content = draft.trim();
    if (!content || sendMessage.isPending || editMessage.isPending) return;

    // The message itself is the news now; clear the indicator immediately rather
    // than letting it linger for the rest of its TTL.
    stopTyping();

    if (editing) {
      editMessage.mutate(
        { messageId: editing.id, content },
        {
          onSuccess: () => {
            setDraft("");
            setEditing(null);
            setEmojiOpen(false);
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
          setEmojiOpen(false);
          requestAnimationFrame(stickToBottom);
        },
        onError: (err) => console.error("send failed:", err),
      }
    );
  };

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

  const startReply = useCallback((message: MessageRow) => {
    closeAllPopovers();
    setEditing(null);
    setReplyTo(message);
    inputRef.current?.focus();
  }, [closeAllPopovers]);

  const startEdit = useCallback((message: MessageRow) => {
    closeAllPopovers();
    setReplyTo(null);
    setEditing(message);
    setDraft(message.content ?? "");
    inputRef.current?.focus();
  }, [closeAllPopovers]);

  const clearComposerMode = () => {
    closeAllPopovers();
    setReplyTo(null);
    if (editing) setDraft("");
    setEditing(null);
  };

  const reactToMessage = useCallback((messageId: string, emoji: string) => {
    toggleReaction.mutate({ messageId, emoji });
    setReactionFor(null);
    setReactionAnchor(null);
    setMoreFor(null);
    setMoreAnchor(null);
  }, [toggleReaction]);

  const togglePin = (messageId: string) => {
    const target = messages.find((m) => m.id === messageId);
    if (!target) return;
    pinMessage.mutate({ messageId, pinned: !target.pinnedAt });
    setMoreFor(null);
    setMoreAnchor(null);
  };

  /** Send a media/attachment message after its bytes were uploaded to storage. */
  const sendMedia = useCallback((attachments: UploadMeta[], caption = "") => {
    if (!attachments.length) return;
    const first = attachments[0];
    sendMessage.mutate(
      { content: caption.trim(), replyToId: replyTo?.id ?? null, type: first.type, attachments },
      {
        onSuccess: () => {
          setDraft("");
          setReplyTo(null);
          setEditing(null);
          closeAllPopovers();
          requestAnimationFrame(stickToBottom);
        },
        onError: (err) => {
          console.error("send media failed:", err);
        },
      }
    );
  }, [sendMessage, replyTo, closeAllPopovers, stickToBottom]);

  /** Reject files the active storage backend cannot take, before uploading them. */
  const checkSizes = async (files: File[], kind?: UploadKind): Promise<File[]> => {
    const limits = await fetchUploadLimits();
    const allowed: File[] = [];
    for (const file of files) {
      const effective = kind ?? (file.type.startsWith("image/") ? "photo"
        : file.type.startsWith("video/") ? "video"
        : file.type.startsWith("audio/") ? "audio"
        : "document");
      const limit = limits[effective] ?? maxBytesFor(effective);
      if (file.size > limit) {
        toast(`${file.name} is too large`, {
          description: `Max ${formatLimit(limit)} for this type.`,
        });
        continue;
      }
      allowed.push(file);
    }
    return allowed;
  };

  /**
   * Stage picked files instead of sending them straight away.
   *
   * Previously choosing a photo uploaded and sent it in one motion, so there
   * was no way to add a caption and no chance to back out after picking the
   * wrong file. The confirm step is where both of those live.
   */
  const stageFiles = async (files: File[], kind?: UploadKind) => {
    const list = (await checkSizes(Array.from(files), kind)).filter((f) => f.size > 0);
    if (!list.length) return;
    setPendingKind(kind);
    setPendingCaption("");
    setPendingFiles(list);
  };

  const cancelPending = useCallback(() => {
    setPendingFiles(null);
    setPendingKind(undefined);
    setPendingCaption("");
  }, []);

  /** Upload the chosen files to storage, then attach them to a new message. */
  const sendFiles = async (files: File[], kind?: UploadKind, caption = "") => {
    const list = (await checkSizes(Array.from(files), kind)).filter((f) => f.size > 0);
    if (!list.length) return;
    try {
      const metas: UploadMeta[] = [];
      for (let i = 0; i < list.length; i++) {
        const original = list[i];
        // Shrink photos in the browser first: a phone photo is often 5–12 MB and
        // nobody needs that in a chat bubble.
        const f = original.type.startsWith("image/")
          ? await compressImage(original, { maxEdge: 1920, quality: 0.85 })
          : original;
        setMediaProgress({ label: f.name || "file", index: i, total: list.length, fraction: 0 });
        const probe =
          f.type.startsWith("image/") || f.type.startsWith("video/")
            ? await probeFile(f)
            : { width: null, height: null, duration: null };
        metas.push(
          await uploadFile(f, { kind, ...probe, onProgress: (fraction) => setMediaProgress({ label: f.name || "file", index: i, total: list.length, fraction }) })
        );
      }
      setMediaProgress(null);
      sendMedia(metas, caption);
    } catch (err) {
      console.error(err);
      toast("Upload failed", { description: (err as Error)?.message });
    } finally {
      setMediaProgress(null);
    }
  };

  const pickImages = () => imageInputRef.current?.click();
  const pickDocument = () => docInputRef.current?.click();
  const pickMusic = () => musicInputRef.current?.click();

  const startRecording = (mode: RecordingMode) => {
    closeAllPopovers();
    setDraft("");
    setRecording(mode);
  };

  /** Called by the recorder once the user finalises a clip (audio/video). */
  const submitRecording = async (blob: Blob, durationMs: number) => {
    setRecording(null);
    try {
      const kind: UploadKind = blob.type.startsWith("video/") ? "video_message" : "voice";
      const file = new File([blob], kind === "voice" ? "voice-message.webm" : "video-message.webm", {
        type: blob.type || (kind === "voice" ? "audio/webm" : "video/webm"),
      });
      setMediaProgress({ label: kind === "voice" ? "Voice message" : "Video message", index: 0, total: 1, fraction: 0 });
      const meta = await uploadFile(file, {
        kind,
        duration: durationMs,
        onProgress: (fraction) =>
          setMediaProgress({ label: kind === "voice" ? "Voice message" : "Video message", index: 0, total: 1, fraction }),
      });
      setMediaProgress(null);
      sendMedia([meta]);
    } catch (err) {
      console.error(err);
      toast("Couldn't send your recording", { description: (err as Error)?.message });
    } finally {
      setMediaProgress(null);
    }
  };

  const copyMessage = async (message: MessageRow) => {
    closeAllPopovers();
    if (!message.content || message.deletedAt) return;
    await navigator.clipboard.writeText(message.content);
    toast("Message copied");
  };

  /**
   * Copy every selected message as plain text, oldest-first, each prefixed with
   * its author the way a chat export reads.
   */
  const copySelected = useCallback(async () => {
    const lines = selectedMessages
      .filter((m) => !m.deletedAt && m.content)
      .map((m) => `${senderLabel(m)}: ${m.content}`);
    if (lines.length === 0) {
      toast("Nothing to copy");
      return;
    }
    await navigator.clipboard.writeText(lines.join("\n"));
    toast(`${lines.length} ${lines.length === 1 ? "message" : "messages"} copied`);
    clearSelection();
  }, [selectedMessages, clearSelection]);

  /** Only your own messages can be deleted, so the bulk button hides otherwise. */
  const canDeleteSelected =
    selectedMessages.length > 0 &&
    selectedMessages.every((m) => m.senderId === currentUserId && !m.deletedAt);

  const deleteSelected = useCallback(() => {
    const targets = selectedMessages.filter((m) => m.senderId === currentUserId);
    clearSelection();
    for (const m of targets) {
      if (isTempId(m.id)) {
        discardMessage(m.id);
        continue;
      }
      deleteMessage.mutate(m.id);
    }
    toast(`${targets.length} ${targets.length === 1 ? "message" : "messages"} deleted`, {
      description: "They're gone for everyone in this chat.",
    });
  }, [selectedMessages, currentUserId, clearSelection, deleteMessage, discardMessage]);

  /**
   * Scroll to a message and flash it.
   *
   * If it is not in the loaded page (a reply to something from last month, or
   * the pinned banner), fetch the window around it first — previously this just
   * gave up with a toast.
   */
  const jumpToMessage = useCallback(
    async (messageId: string) => {
      const find = () =>
        scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);

      let el = find();
      if (!el) {
        const loaded = await loadMessageContext(messageId);
        if (!loaded) {
          toast("Couldn't find that message");
          return;
        }
        // Let React paint the spliced-in rows before looking for the node.
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        el = find();
        if (!el) return;
      }

      el.scrollIntoView({ block: "center", behavior: "smooth" });
      setHighlightedMessageId(messageId);
      window.setTimeout(
        () => setHighlightedMessageId((current) => (current === messageId ? null : current)),
        1400
      );
    },
    [loadMessageContext]
  );

  /** Tapping @someone opens their profile — the same place the header goes. */
  const handleMention = useCallback(
    (username: string) => {
      const member = groupMembers?.find((m) => m.username.toLowerCase() === username);
      if (member) {
        onOpenMemberProfile?.(member.userId);
        return;
      }
      if (peerUsername && peerUsername.toLowerCase() === username) {
        onOpenProfile?.();
      }
    },
    [groupMembers, peerUsername, onOpenMemberProfile, onOpenProfile]
  );

  /** Tapping #tag searches for it, reusing the existing message search. */
  const handleHashtag = useCallback(
    (tag: string) => {
      onSearch?.(`#${tag}`);
    },
    [onSearch]
  );

  /**
   * Delete immediately (the mutation is optimistic) and offer an Undo, instead
   * of a blocking native confirm dialog that stalls the whole tab.
   *
   * Undo is only offered for plain text: deleting also removes the attachment
   * bytes from storage, so a media message genuinely cannot come back.
   */
  const requestDelete = useCallback((message: MessageRow) => {
    closeAllPopovers();
    if (isTempId(message.id)) {
      discardMessage(message.id);
      return;
    }
    deleteMessage.mutate(message.id, {
      onError: (err) => {
        toast("Couldn't delete that message", { description: (err as Error)?.message });
      },
    });

    const canUndo = message.attachments.length === 0 && !!message.content;
    toast("Message deleted", {
      description: canUndo ? "It's gone for everyone in this chat." : "Attachments were removed too.",
      ...(canUndo
        ? {
            action: {
              label: "Undo",
              onClick: () => restoreMessage.mutate({ messageId: message.id, content: message.content ?? "" }),
            },
          }
        : {}),
    });
  }, [closeAllPopovers, deleteMessage, discardMessage, restoreMessage]);

  /** Re-send a message whose upload failed; the failed row goes away with it. */
  const retryMessage = useCallback((messageId: string) => {
    const message = messages.find((m) => m.id === messageId);
    if (!message) return;
    discardMessage(messageId);
    sendMessage.mutate({
      content: message.content ?? "",
      replyToId: message.replyToId,
      type: message.type,
      attachments: message.attachments.map((a) => ({
        type: a.type,
        key: a.key,
        url: a.url,
        filename: a.filename,
        size: a.size,
        mimeType: a.mimeType,
        width: a.width,
        height: a.height,
        duration: a.duration,
      })),
    });
  }, [discardMessage, sendMessage, messages]);

  const moreMessage = moreFor ? messages.find((m) => m.id === moreFor) ?? null : null;
  const moreMsgDeleted = moreMessage?.deletedAt ? true : false;

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col bg-canvas"
      onDragOver={(e) => {
        // Only react to an actual file drag — dragging selected text over the
        // thread should not put the composer into "drop a file" mode.
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        if (!readOnlyChannel) setDragging(true);
      }}
      onDragLeave={(e) => {
        // Fires for every child too; ignore the ones that stay inside.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        if (readOnlyChannel) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length) void stageFiles(files);
      }}
    >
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

      {/*
        Pinned banner. Sits between the header and the thread, like Telegram's:
        the pin already existed in the database but nothing ever displayed it,
        so a pinned message was invisible unless you scrolled onto it.
      */}
      {pinnedMessage && !selectable && (
        <div className="flex items-center gap-2 border-b border-line bg-panel/80 px-3 py-1.5 backdrop-blur sm:px-6">
          <span className="text-accent">
            <PinMini />
          </span>
          <button
            onClick={() => void jumpToMessage(pinnedMessage.id)}
            className="min-w-0 flex-1 text-left"
          >
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-accent">
              Pinned message
            </span>
            <span className="block truncate text-[13px] text-mist">
              {previewText(pinnedMessage)}
            </span>
          </button>
          {canPin && (
            <IconButton label="Unpin message" onClick={() => togglePin(pinnedMessage.id)}>
              <XMini />
            </IconButton>
          )}
        </div>
      )}

      {/* Bulk-selection bar, replacing the pinned banner while it is active. */}
      {selectable && (
        <div className="flex items-center gap-2 border-b border-line bg-panel/90 px-3 py-1.5 backdrop-blur sm:px-6">
          <IconButton label="Cancel selection" onClick={clearSelection}>
            <XMini />
          </IconButton>
          <span className="flex-1 text-[13px] font-semibold text-ink">
            {selectedIds.size} selected
          </span>
          <button
            onClick={copySelected}
            className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-mist transition hover:text-ink"
          >
            Copy
          </button>
          <button
            onClick={() => setForwarding(selectedMessages)}
            className="rounded-full bg-accent px-3 py-1.5 text-[13px] font-semibold text-white transition hover:brightness-110"
          >
            Forward
          </button>
          {canDeleteSelected && (
            <button
              onClick={deleteSelected}
              className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-danger transition hover:brightness-110"
            >
              Delete
            </button>
          )}
        </div>
      )}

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

        {/*
          Older history. The spinner doubles as the affordance for people who
          scroll with a mouse wheel that outruns the fetch; the manual button is
          the keyboard-reachable path to the same thing.
        */}
        {!isLoading && hasVisibleMessages && hasMoreOlder && (
          <div className="flex items-center justify-center py-3">
            {loadingOlder ? (
              <span className="flex items-center gap-2 text-[13px] text-mist">
                <Dots />
                <span className="sr-only">Loading earlier messages</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void fetchOlder()}
                className="rounded-full bg-panel-2 px-3 py-1.5 text-[13px] text-mist transition hover:text-ink"
              >
                Load earlier messages
              </button>
            )}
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
              {chat?.type === "channel" ? (
                <p className="mt-0.5 text-sm text-mist">
                  {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? "subscriber" : "subscribers"}
                </p>
              ) : chat?.type === "group" ? (
                <p className="mt-0.5 text-sm text-mist">
                  {chat?.memberCount ?? 0} {chat?.memberCount === 1 ? "member" : "members"}
                </p>
              ) : (
                <>
                  {chat?.peer?.username && (
                    <p className="text-sm text-accent">@{chat.peer.username}</p>
                  )}
                  {chat?.peer?.bio && (
                    <p className="mx-auto mt-2 max-w-sm whitespace-pre-wrap text-sm leading-relaxed text-mist">
                      {chat.peer.bio}
                    </p>
                  )}
                </>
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
          group={chat?.type === "group"}
          showAvatars={!!chat?.peer || chat?.type === "group"}
          avatarLabel={title}
          avatarSrc={chat?.peer?.image ?? null}
          reactionPickerFor={reactionFor}
          moreMenuFor={moreFor}
          highlightedMessageId={highlightedMessageId}
          memberUsernames={memberUsernames}
          onMention={handleMention}
          onHashtag={handleHashtag}
          selectable={selectable}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onToggleReactionPicker={openReaction}
          onToggleMoreMenu={openMore}
          onReact={reactToMessage}
          onJumpToMessage={jumpToMessage}
          onRetryMessage={retryMessage}
          othersReadAt={chat?.othersReadAt ?? null}
          receiptsVisible={chat?.receiptsVisible ?? false}
        />
      </div>

      {/* Reaction picker — portal, viewport clamped (never overflows) */}
      <Popover
        open={!!reactionFor && !!reactionAnchor}
        anchor={reactionAnchor}
        onClose={() => {
          setReactionFor(null);
          setReactionAnchor(null);
        }}
        triggerRef={reactionTriggerRef}
        closeOnScrollEls={[scrollRef]}
        alignX={reactionAlign}
        preferY="auto"
        width={340}
        zIndex={70}
      >
        <EmojiPickerPanel
          onPick={(char) => reactionFor && reactToMessage(reactionFor, char)}
          quick={QUICK_REACTIONS}
          bodyHeight="min(52vh, 420px)"
          placeholder="Search emoji"
        />
      </Popover>

      {/* More / actions menu — portal, viewport clamped */}
      <Popover
        open={!!moreFor && !!moreAnchor && !!moreMessage}
        anchor={moreAnchor}
        onClose={() => {
          setMoreFor(null);
          setMoreAnchor(null);
        }}
        triggerRef={moreTriggerRef}
        closeOnScrollEls={[scrollRef]}
        alignX={moreAlign}
        preferY="auto"
        width={200}
        zIndex={70}
      >
        <div className="overflow-hidden rounded-2xl border border-line bg-panel-2/95 p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)] backdrop-blur-xl">
          {moreMessage && (
            <MenuGroup>
              <MenuItem icon={<ReplyIcon />} onClick={() => moreMessage && startReply(moreMessage)}>
                Reply
              </MenuItem>
              {!moreMsgDeleted && (
                <MenuItem
                  icon={<ForwardIcon />}
                  onClick={() => {
                    closeAllPopovers();
                    if (moreMessage) setForwarding([moreMessage]);
                  }}
                >
                  Forward
                </MenuItem>
              )}
              {!moreMsgDeleted && moreMessage.content && (
                <MenuItem icon={<CopyIcon />} onClick={() => moreMessage && copyMessage(moreMessage)}>
                  Copy text
                </MenuItem>
              )}
              {!moreMsgDeleted && (
                <MenuItem
                  icon={<CheckIcon />}
                  onClick={() => {
                    const id = moreMessage?.id;
                    closeAllPopovers();
                    if (id) setSelectedIds(new Set([id]));
                  }}
                >
                  Select
                </MenuItem>
              )}
              {canPin && !moreMsgDeleted && (
                <MenuItem
                  icon={<PinIcon filled={!!moreMessage.pinnedAt} />}
                  onClick={() => moreMessage && togglePin(moreMessage.id)}
                >
                  {moreMessage.pinnedAt ? "Unpin" : "Pin"}
                </MenuItem>
              )}
              {moreMessage.senderId === currentUserId && !moreMsgDeleted && (
                <MenuItem icon={<EditIcon />} onClick={() => moreMessage && startEdit(moreMessage)}>
                  Edit
                </MenuItem>
              )}
              {moreMessage.senderId === currentUserId && !moreMsgDeleted && (
                <MenuItem icon={<TrashIcon />} danger onClick={() => moreMessage && requestDelete(moreMessage)}>
                  Delete
                </MenuItem>
              )}
            </MenuGroup>
          )}
        </div>
      </Popover>

      {/* Drag-and-drop target hint */}
      {dragging && !readOnlyChannel && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent/70 bg-accent/10 backdrop-blur-sm">
          <span className="rounded-full bg-panel px-4 py-2 text-[14px] font-semibold text-ink shadow-lg">
            Drop files to attach
          </span>
        </div>
      )}

      {/* Confirm-and-caption sheet for staged files */}
      {pendingFiles && pendingFiles.length > 0 && (
        <AttachmentComposer
          files={pendingFiles}
          caption={pendingCaption}
          onCaptionChange={setPendingCaption}
          onRemove={(index) => {
            setPendingFiles((prev) => {
              const next = (prev ?? []).filter((_, i) => i !== index);
              return next.length ? next : null;
            });
          }}
          onCancel={cancelPending}
          onSend={() => {
            const files = pendingFiles;
            const kind = pendingKind;
            const caption = pendingCaption;
            cancelPending();
            void sendFiles(files, kind, caption);
          }}
        />
      )}

      <ForwardModal
        open={!!forwarding && forwarding.length > 0}
        onClose={() => setForwarding(null)}
        messages={forwarding ?? []}
        currentUserId={currentUserId}
        onForwarded={() => clearSelection()}
      />

      {!atBottom && hasVisibleMessages && (
        <button
          onClick={stickToBottom}
          aria-label="Jump to latest message"
          className="absolute bottom-[96px] left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-panel/95 text-mist shadow-lg backdrop-blur transition-all hover:text-ink"
        >
          <Down />
        </button>
      )}

      {(sendMessage.isError || editMessage.isError || deleteMessage.isError || toggleReaction.isError || pinMessage.isError) && (
        <div className="px-5 pb-1 text-center text-xs text-danger">
          {(sendMessage.error as Error)?.message ||
            (editMessage.error as Error)?.message ||
            (deleteMessage.error as Error)?.message ||
            (toggleReaction.error as Error)?.message ||
            (pinMessage.error as Error)?.message ||
            "Action failed"}
        </div>
      )}

      {/* Composer */}
      {readOnlyChannel && (
        <div className="relative z-10 mx-3 mb-3 flex items-center gap-2.5 rounded-2xl border border-line bg-panel px-4 py-2.5 text-[13px] text-mist">
          <span className="shrink-0 rounded-md bg-accent/15 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-accent">
            Channel
          </span>
          Only the owner can post — you can read and react.
        </div>
      )}
      {/* @mention autocomplete, anchored just above the composer. */}
      {mentionSuggestions.length > 0 && !readOnlyChannel && (
        <div className="relative z-20 px-2 sm:px-4">
          <ul
            role="listbox"
            aria-label="Mention someone"
            className="mb-1 overflow-hidden rounded-2xl border border-line bg-panel-2/95 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)] backdrop-blur-xl"
          >
            {mentionSuggestions.map((m, i) => (
              <li key={m.userId}>
                <button
                  role="option"
                  aria-selected={i === mentionIndex}
                  onClick={() => applyMention(m.username)}
                  onMouseEnter={() => setMentionIndex(i)}
                  className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                    i === mentionIndex ? "bg-white/[0.06]" : "hover:bg-white/[0.04]"
                  }`}
                >
                  <Avatar label={m.name || m.username} src={m.image} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
                    {m.displayName || m.name || m.username}
                  </span>
                  <span className="shrink-0 text-xs text-mist">@{m.username}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div
        className={`relative z-10 shrink-0 px-2 pb-2 sm:px-4 sm:pb-3 ${
          readOnlyChannel ? "hidden" : ""
        }`}
      >
        {mediaProgress && (
          <div className="mb-1.5 flex items-center gap-3 rounded-2xl border border-line bg-panel-2/95 px-3 py-2 shadow-sm">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent">
              <Spinner className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm text-ink">{mediaProgress.label}</span>
                <span className="shrink-0 text-xs tabular-nums text-mist">
                  {mediaProgress.total > 1 ? `${mediaProgress.index + 1}/${mediaProgress.total} · ` : ""}
                  {Math.round(mediaProgress.fraction * 100)}%
                </span>
              </span>
              <span className="mt-1 block h-1 overflow-hidden rounded-full bg-white/[0.08]">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-150 ease-out"
                  style={{ width: `${Math.max(3, mediaProgress.fraction * 100)}%` }}
                />
              </span>
            </span>
          </div>
        )}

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

        {/* Emoji picker (composer insert) */}
        <Popover
          open={emojiOpen && !!emojiAnchor}
          anchor={emojiAnchor}
          onClose={() => {
            setEmojiOpen(false);
            setEmojiAnchor(null);
          }}
          triggerRef={emojiBtnRef}
          alignX="start"
          preferY="above"
          width={344}
          zIndex={65}
        >
          <EmojiPickerPanel
            onPick={(char) => {
              setDraft((d) => d + char);
              inputRef.current?.focus();
            }}
            quick={QUICK_REACTIONS}
            bodyHeight="min(46vh, 400px)"
          />
        </Popover>

        {/* In-browser voice / video-message recorder */}
        {recording && (
          <div className="mb-1.5">
            <RecorderBar
              mode={recording}
              onCancel={() => setRecording(null)}
              onSend={(blob, duration) => submitRecording(blob, duration)}
            />
          </div>
        )}

        {/* Hidden file inputs driven by the attach menu */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            const files = e.target.files;
            if (files && files.length) void stageFiles(Array.from(files));
            e.target.value = "";
          }}
        />
        <input
          ref={docInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = e.target.files;
            if (files && files.length) void stageFiles(Array.from(files));
            e.target.value = "";
          }}
        />
        <input
          ref={musicInputRef}
          type="file"
          accept="audio/*"
          multiple
          hidden
          onChange={(e) => {
            const files = e.target.files;
            if (files && files.length) void stageFiles(Array.from(files), "audio");
            e.target.value = "";
          }}
        />

        {/* Attach menu */}
        <Popover
          open={attachOpen && !!attachAnchor}
          anchor={attachAnchor}
          onClose={() => {
            setAttachOpen(false);
            setAttachAnchor(null);
          }}
          triggerRef={attachBtnRef}
          alignX="start"
          preferY="above"
          width={240}
          zIndex={66}
        >
          <div className="overflow-hidden rounded-2xl border border-line bg-panel-2/95 p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)] backdrop-blur-xl">
            <MenuGroup>
              <MenuItem icon={<PhotoIcon />} onClick={() => { closeAllPopovers(); pickImages(); }}>
                Photo or video
              </MenuItem>
              <MenuItem icon={<VideoIcon />} onClick={() => { closeAllPopovers(); startRecording("video_message"); }}>
                Record video message
              </MenuItem>
              <MenuItem icon={<FileBoxIcon />} onClick={() => { closeAllPopovers(); pickDocument(); }}>
                Document / file
              </MenuItem>
              <MenuItem icon={<MusicIcon />} onClick={() => { closeAllPopovers(); pickMusic(); }}>
                Music / audio
              </MenuItem>
            </MenuGroup>
          </div>
        </Popover>

        <div className="flex items-center gap-1.5 rounded-[24px] border border-line bg-panel-2 px-2 py-1.5 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.5)] transition-all focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/25">
          <button
            ref={attachBtnRef}
            onClick={toggleAttach}
            disabled={sendingMedia || !!recording}
            aria-label="Attach and send files"
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
              attachOpen ? "bg-white/[0.08] text-accent" : "text-mist hover:bg-white/[0.06] hover:text-ink"
            }`}
          >
            {sendingMedia ? <Spinner className="h-5 w-5" /> : <Paperclip />}
          </button>

          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // Announce typing only for real content: clearing the box or
              // pasting nothing should not light up the other side.
              if (e.target.value.trim()) onKeystroke();
              else stopTyping();
              if (e.target.value.trim() && emojiOpen) {
                // Don't let the picker hover over an actively typed message.
                setEmojiOpen(false);
                setEmojiAnchor(null);
              }
            }}
            onPaste={(e) => {
              // Pasting a screenshot should attach it, not silently do nothing.
              const files = Array.from(e.clipboardData.files);
              if (files.length === 0) return;
              e.preventDefault();
              void stageFiles(files);
            }}
            onKeyDown={(e) => {
              // The mention list owns the arrows/Enter/Escape while it is open,
              // otherwise Enter would send "@ana" instead of completing it.
              if (mentionSuggestions.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mentionSuggestions.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex(
                    (i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length
                  );
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const pick = mentionSuggestions[mentionIndex] ?? mentionSuggestions[0];
                  applyMention(pick.username);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setDraft((prev) => prev.replace(/@([a-zA-Z0-9_]*)$/, ""));
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                if (prefs.sendWithEnter) {
                  e.preventDefault();
                  submit();
                }
              }
            }}
            rows={1}
            placeholder="Message"
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label="Message"
            className="mc-chat-text max-h-[132px] min-w-0 flex-1 resize-none self-center overflow-y-auto bg-transparent px-1 py-[9px] leading-snug text-ink placeholder:text-fog"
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
                ref={emojiBtnRef}
                onClick={toggleEmoji}
                aria-label="Emoji"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/[0.06] ${
                  emojiOpen ? "bg-white/[0.08] text-accent" : "text-mist hover:text-ink"
                }`}
              >
                <Smile />
              </button>
              <button
                onClick={() => startRecording("voice")}
                disabled={sendingMedia || !!recording}
                aria-label="Record a voice message"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink disabled:opacity-40"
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
const MessageGroup = React.memo(function MessageGroup({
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
  onJumpToMessage,
  onRetryMessage,
  othersReadAt,
  receiptsVisible,
}: {
  messages: MessageRow[];
  currentUserId?: string;
  /** Everyone else has read up to this instant (ISO). Null = nobody has. */
  othersReadAt?: string | null;
  /** Whether receipts may be displayed at all (mutual privacy setting). */
  receiptsVisible?: boolean;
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
  onReact: (messageId: string, emoji: string) => void;
  onJumpToMessage: (messageId: string) => void;
  onRetryMessage: (messageId: string) => void;
}) {
  const avatarSize = 30;

  const visibleMessages = messages.filter((message) => !message.deletedAt);

  return (
    <div className="flex flex-col">
      {visibleMessages.map((m, idx) => {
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
            <React.Fragment key={m.id}>
              {(dayChanged || idx === 0) && <DayPill iso={m.createdAt} />}
              <SystemNotice text={m.content ?? ""} />
            </React.Fragment>
          );
        }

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
                      <Avatar
                        label={group ? m.senderName || `@${m.senderUsername ?? "?"}` : avatarLabel ?? "?"}
                        src={senderImage}
                        size={avatarSize}
                      />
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
                senderName={showName ? senderLabelText : null}
                reactActive={reactionPickerFor === m.id}
                moreActive={moreMenuFor === m.id}
                onToggleReactionPicker={onToggleReactionPicker}
                onToggleMoreMenu={onToggleMoreMenu}
                onReact={onReact}
                onJumpToMessage={onJumpToMessage}
                onRetry={onRetryMessage}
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
              />
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
});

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

/** A centred, non-interactive line describing something that happened. */
function SystemNotice({ text }: { text: string }) {
  return (
    <div className="my-2 flex justify-center px-6">
      <span className="rounded-full bg-panel/70 px-3 py-1 text-center text-[12px] leading-snug text-mist ring-1 ring-line">
        {text}
      </span>
    </div>
  );
}

/** Compact view counts: 1.2K rather than 1243. */
function formatViews(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

function EyeGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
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
const Bubble = React.memo(function Bubble({
  message,
  mine,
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
  onJumpToMessage,
  onRetry,
  seen,
  memberUsernames,
  onMention,
  onHashtag,
  selectable,
  selected,
  onToggleSelect,
}: {
  message: MessageRow;
  mine: boolean;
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
  onReact: (messageId: string, emoji: string) => void;
  onJumpToMessage: (messageId: string) => void;
  onRetry: (messageId: string) => void;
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
}) {
  const OUTER = "var(--radius-bubble, 16px)";
  const ATTACHED = "7px";
  const deleted = !!message.deletedAt;
  // "read" only ever applies to a message that actually reached the server.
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
  const actions = !deleted && (
    <div className="bubble-actions flex shrink-0 flex-col gap-0.5 self-end pb-0.5">
      <BubbleAction
        label="React"
        active={reactActive}
        onTriggerClick={onToggleReactionPicker}
        triggerFor={message.id}
        kind="react"
      >
        <SmileMini />
      </BubbleAction>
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

  const bubble = (
    <div
      data-bubble={message.id}
      className={`${mine ? "bubble-out" : "bubble-in"} relative min-w-0 px-3 py-1.5 shadow-sm`}
      style={radius}
    >
      {message.pinnedAt && (
        <div
          className={`mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider ${
            mine ? "text-white/70" : "text-accent"
          }`}
        >
          <PinMini />
          Pinned
        </div>
      )}
      {(message.isForwarded || message.forwardedFrom) && (
        <div
          className={`mb-0.5 flex items-center gap-1 text-[11px] italic ${
            mine ? "text-white/70" : "text-mist"
          }`}
        >
          <ForwardMini />
          Forwarded{message.forwardedFromName ? ` from ${message.forwardedFromName}` : ""}
        </div>
      )}
      {senderName && !mine && (
        <div
          className="mb-0.5 max-w-[92%] truncate text-[13px] font-semibold leading-tight"
          style={{ color: "var(--mc-name-color, " + senderNameColor(message.senderId) + ")" }}
        >
          {senderName}
        </div>
      )}
      {message.replyTo && (
        <button
          onClick={() => onJumpToMessage(message.replyTo!.id)}
          className="mb-1.5 block w-full rounded-xl bg-black/10 px-2 py-1 text-left text-xs ring-1 ring-white/10 transition-colors hover:bg-black/20"
        >
          <div className="font-semibold text-accent">{senderLabel(message.replyTo)}</div>
          <div className="truncate opacity-80">{previewText(message.replyTo)}</div>
        </button>
      )}
      {message.attachments.length > 0 ? (
        <div className="flex flex-col">
          <MessageAttachments
            attachments={message.attachments}
            mine={mine}
            caption={message.content}
          />
          {message.content ? (
            <p className="mt-1 whitespace-pre-wrap break-words text-[15px] leading-snug text-inherit">
              <MessageText
                text={message.content}
                memberUsernames={memberUsernames}
                onMention={onMention}
                onHashtag={onHashtag}
              />
            </p>
          ) : null}
          <div className="mt-1 flex justify-end">
            <TimeRow
              mine={mine}
              createdAt={createdAt}
              editedAt={editedAt}
              status={status}
              onRetry={handleRetry}
              viewCount={message.viewCount ?? null}
            />
          </div>
        </div>
      ) : (
        <>
          <p className={`mc-chat-text whitespace-pre-wrap break-words leading-snug ${deleted ? "italic opacity-70" : ""}`}>
            {deleted ? "" : message.content ? (
              <MessageText
                text={message.content}
                memberUsernames={memberUsernames}
                onMention={onMention}
                onHashtag={onHashtag}
              />
            ) : null}
          </p>
          <span
            className={`float-right ml-2 mt-1.5 inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide ${
              mine ? "text-white/70" : "text-mist/75"
            }`}
          >
            {formatTime(createdAt)}
            {mine && !deleted && <DeliveryMark status={status} onRetry={handleRetry} />}
            {editedAt && !deleted ? <em className="not-italic opacity-70">· edited</em> : null}
          </span>
        </>
      )}

      {message.reactions.length > 0 && (
        <div className="clear-both mt-1.5 flex flex-wrap gap-1">
          {message.reactions.map((r) => (
            <button
              key={r.emoji}
              onClick={() => onReact(message.id, r.emoji)}
              className={`reaction-pill ${r.reactedByMe ? "mine" : ""}`}
              aria-label={`React ${r.emoji}`}
            >
              <span className="emoji-text">{r.emoji}</span>
              <span className="pill-count">{r.count}</span>
            </button>
          ))}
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
          selected ? "bg-accent/15 ring-1 ring-accent/50" : "hover:bg-white/[0.03]"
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
          <div className="min-w-0">{bubble}</div>
        </>
      ) : (
        <>
          <div className="min-w-0">{bubble}</div>
          {actions}
        </>
      )}
    </div>
  );
});

/**
 * Review staged attachments before they are sent, and add a caption.
 *
 * Object URLs are created for the previews and revoked when the list changes,
 * so picking a large album and cancelling does not leak the blobs.
 */
function AttachmentComposer({
  files,
  caption,
  onCaptionChange,
  onRemove,
  onCancel,
  onSend,
}: {
  files: File[];
  caption: string;
  onCaptionChange: (value: string) => void;
  onRemove: (index: number) => void;
  onCancel: () => void;
  onSend: () => void;
}) {
  // Derived from the files, so a memo rather than state-in-an-effect. The
  // effect below exists purely to revoke them once they are no longer rendered.
  const previews = useMemo(
    () =>
      files.map((f) =>
        f.type.startsWith("image/") || f.type.startsWith("video/")
          ? URL.createObjectURL(f)
          : null
      ),
    [files]
  );

  useEffect(() => {
    return () => {
      for (const u of previews) if (u) URL.revokeObjectURL(u);
    };
  }, [previews]);

  const total = files.reduce((sum, f) => sum + f.size, 0);

  return (
    <div className="absolute inset-x-0 bottom-0 z-40 border-t border-line bg-panel/97 px-3 pb-3 pt-2.5 backdrop-blur-xl sm:px-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="flex-1 text-[13px] font-semibold text-ink">
          {files.length === 1 ? files[0].name : `${files.length} files`}
          <span className="ml-2 font-normal text-mist">{formatBytes(total)}</span>
        </span>
        <IconButton label="Cancel attachment" onClick={onCancel}>
          <XMini />
        </IconButton>
      </div>

      <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
        {files.map((file, i) => (
          <div key={`${file.name}-${i}`} className="relative shrink-0">
            {previews[i] && file.type.startsWith("image/") ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={previews[i]!}
                alt={file.name}
                className="h-[68px] w-[68px] rounded-xl object-cover ring-1 ring-line"
              />
            ) : previews[i] ? (
              <video
                src={previews[i]!}
                muted
                className="h-[68px] w-[68px] rounded-xl object-cover ring-1 ring-line"
              />
            ) : (
              <span className="flex h-[68px] w-[68px] flex-col items-center justify-center gap-1 rounded-xl bg-panel-2 px-1 ring-1 ring-line">
                <span className="text-accent">
                  <PaperclipMini />
                </span>
                <span className="w-full truncate px-1 text-center text-[9px] text-mist">
                  {file.name}
                </span>
              </span>
            )}
            <button
              onClick={() => onRemove(i)}
              aria-label={`Remove ${file.name}`}
              className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-panel text-mist ring-1 ring-line transition-colors hover:text-ink"
            >
              <XTiny />
            </button>
          </div>
        ))}
      </div>

      <div className="flex items-end gap-2">
        <input
          value={caption}
          onChange={(e) => onCaptionChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder="Add a caption…"
          maxLength={MAX_MESSAGE_LENGTH}
          aria-label="Caption"
          autoFocus
          className="mc-chat-text min-w-0 flex-1 rounded-2xl bg-panel-2 px-3.5 py-2.5 text-ink placeholder:text-fog focus:outline-none focus:ring-2 focus:ring-accent/60"
        />
        <button
          onClick={onSend}
          aria-label="Send attachment"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform hover:scale-105 active:scale-95"
        >
          <Send />
        </button>
      </div>
    </div>
  );
}

function PaperclipMini() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function XTiny() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

/**
 * Message body with @mentions and #hashtags highlighted.
 *
 * Uses the same tokenizer the server uses to decide who gets a mention
 * notification, so what is highlighted and what actually pings can never
 * disagree. A mention is only clickable when that person is really in this
 * chat — otherwise "@someone" is just text, matching the server's rule.
 */
function MessageText({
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
  const tokens = useMemo(() => tokenizeMessage(text), [text]);

  return (
    <>
      {tokens.map((token, i) => {
        if (token.kind === "mention" && memberUsernames.has(token.username)) {
          return (
            <button
              key={i}
              type="button"
              onClick={() => onMention(token.username)}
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
              onClick={() => onHashtag(token.tag)}
              className="font-semibold text-accent underline-offset-2 hover:underline"
            >
              {token.value}
            </button>
          );
        }
        return <React.Fragment key={i}>{token.value}</React.Fragment>;
      })}
    </>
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
          ? "bg-white/[0.12] text-accent"
          : "text-mist hover:bg-white/[0.08] hover:text-ink active:bg-white/[0.12]"
      }`}
    >
      {children}
    </button>
  );
}

function MenuGroup({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-0.5">{children}</div>;
}

function MenuItem({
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
      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors hover:bg-white/[0.06] ${
        danger ? "text-danger" : "text-ink"
      }`}
    >
      {icon && <span className="shrink-0 opacity-80">{icon}</span>}
      <span className="whitespace-nowrap">{children}</span>
    </button>
  );
}

function previewText(message: {
  content?: string | null;
  type?: string | null;
  attachments?: MessageRow["attachments"] | null;
  deletedAt?: string | null;
} | null): string {
  if (!message) return "";
  if (message.deletedAt) return "Message";
  if (message.content) return message.content;
  const first = message.attachments?.[0];
  if (first) return attachmentLabel(first);
  if (message.type && message.type !== "text") return message.type;
  return "Message";
}

function senderLabel(sender: { senderName: string | null; senderUsername: string | null }): string {
  return sender.senderName || (sender.senderUsername ? `@${sender.senderUsername}` : "Message");
}

/** Deterministic accent colour for a sender's name in a group (matches avatar hues). */
function senderNameColor(id: string): string {
  const palette = [
    "#5b8cff",
    "#00c9b8",
    "#ff7d4d",
    "#ff9f43",
    "#b18cff",
    "#38b2ff",
    "#ff5fa2",
    "#5ddb6d",
    "#f6c344",
    "#8a7bff",
  ];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Compact timestamp used below media attachments. */
type DeliveryStatus = "pending" | "failed" | "sent" | "read";

function TimeRow({
  mine,
  createdAt,
  editedAt,
  status = "sent",
  onRetry,
  viewCount = null,
}: {
  mine: boolean;
  createdAt: string;
  editedAt: string | null;
  status?: DeliveryStatus;
  onRetry?: () => void;
  /** Channel posts only; null elsewhere. */
  viewCount?: number | null;
}) {
  return (
    <span
      className={`inline-flex select-none items-center gap-1 text-[10px] font-medium leading-none tracking-wide ${
        mine ? "text-white/70" : "text-mist/75"
      }`}
    >
      {viewCount !== null && viewCount > 0 ? (
        <span className="inline-flex items-center gap-0.5" title={`${viewCount} views`}>
          <EyeGlyph />
          {formatViews(viewCount)}
        </span>
      ) : null}
      {formatTime(createdAt)}
      {mine && <DeliveryMark status={status} onRetry={onRetry} />}
      {editedAt ? <em className="not-italic opacity-70">· edited</em> : null}
    </span>
  );
}

/**
 * Delivery mark for your own bubbles: a clock while the request is in flight
 * (optimistic rows appear instantly), a tappable warning if it failed, and the
 * usual check once the server has the message.
 */
function DeliveryMark({ status, onRetry }: { status: DeliveryStatus; onRetry?: () => void }) {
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
        title="Not sent — tap to retry"
        aria-label="Message failed to send, tap to retry"
        className="text-white"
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
  if (status === "read") {
    return (
      <span role="img" aria-label="Seen">
        <DoubleCheck />
      </span>
    );
  }
  return (
    <span role="img" aria-label="Sent">
      <Check />
    </span>
  );
}

function Check() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="opacity-80">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/**
 * "Seen" tick. Two overlapping checks, the second offset, matching the single
 * Check's stroke so the pair reads as one glyph rather than two icons.
 */
function DoubleCheck() {
  return (
    <svg
      width="17"
      height="13"
      viewBox="0 0 28 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="opacity-90"
      aria-hidden="true"
    >
      <path d="M15 6 6.5 17l-4-4" />
      <path d="M25.5 6 17 17l-1.6-1.6" />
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
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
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
function PhotoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}
function VideoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 8-6 4 6 4V8Z" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}
function FileBoxIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}
function MusicIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
    </svg>
  );
}
function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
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
function ForwardIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="m15 17 5-5-5-5" />
      <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12 2.5 2.5 4.5-4.5" />
    </svg>
  );
}

function XMini() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function CheckMini() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function ForwardMini() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m15 17 5-5-5-5" />
      <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
    </svg>
  );
}

function PinMini() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3 21 8l-2.2 2.2a3 3 0 0 1-3.6.4l-1 .9 3 3-1.4 1.4-3-3-.9 1a3 3 0 0 1-.4 3.6L9 20l-5-5 2.5-2.5a3 3 0 0 1 3.6-.4l1-.9-3-3 1.4-1.4 3 3 .9-1a3 3 0 0 1-.4-3.6Z"/></svg>
  );
}
function PinIcon({ filled }: { filled?: boolean }) {
  return filled ? (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3 21 8l-2.2 2.2a3 3 0 0 1-3.6.4l-1 .9 3 3-1.4 1.4-3-3-.9 1a3 3 0 0 1-.4 3.6L9 20l-5-5 2.5-2.5a3 3 0 0 1 3.6-.4l1-.9-3-3 1.4-1.4 3 3 .9-1a3 3 0 0 1-.4-3.6Z"/></svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 4 6 2v5l3 3v2H6v-2l3-3V6Z"/><path d="M12 15v5"/></svg>
  );
}
