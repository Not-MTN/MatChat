"use client";
import { Trans, useT } from "@/lib/i18n";
import { ReportDialog } from "@/components/chat/ReportForm";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toastBad, toastInfo } from "@/lib/ui-toast";
import type { ChatSummary, MessageRow } from "@/lib/chat-format";
import { chatTitle, isTempId } from "@/lib/chat-format";
import type { HeroFrom } from "@/components/motion/hero";
import { countUsage } from "@/lib/usage-stats";
import { useTypingIndicator, useActivitySignal, activityLabel } from "@/lib/use-typing";
import {
  useDeleteMessage,
  useDiscardMessage,
  useEditMessage,
  useChannelDetail,
  useGroupDetail,
  useLoadMessageContext,
  useMarkChatRead,
  useMe,
  usePinnedMessage,
  useMessages,
  usePinMessage,
  useRestoreMessage,
  useDraftPersistence,
  usePostMessageToChat,
  useSendMessage,
  useToggleReaction,
  type DraftSnapshot,
  type SenderInfo,
} from "@/lib/chat-queries";
import {
  MAX_MESSAGE_LENGTH,
  TIMED_MEDIA_OPTIONS,
  } from "@/lib/constants";
import { QUICK_REACTIONS } from "@/lib/emoji-data";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";
import { ForwardModal } from "@/components/chat/ForwardModal";
import { EditHistoryModal } from "@/components/chat/EditHistoryModal";
import { ChatEmptyState } from "@/components/chat/ChatEmptyState";
import { ThreadSkeleton } from "@/components/chat/ThreadSkeleton";
import { JumpToLatest } from "@/components/chat/JumpToLatest";
import { useThreadScroll } from "@/components/chat/use-thread-scroll";
import { useThreadAnchor } from "@/components/chat/use-thread-anchor";
import { useThreadMarks } from "@/components/chat/use-thread-marks";
import { haptics } from "@/lib/haptics";
import { ComposerStatusStrip } from "./ComposerStatusStrip";
import { UploadRing, XGlyphMini } from "./UploadRing";
import { HiddenFileInputs } from "./HiddenFileInputs";
import { encodeMessageWithEffect, type MessageSendEffectId } from "@/lib/chat-themes";
import { UndoSendBar } from "./UndoSendBar";
import { PinnedBanner } from "./PinnedBanner";
import { ChatHeader, headerSubtitle } from "./ChatHeader";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { SlashCommandPalette } from "./SlashCommandPalette";
import { SecretChatBanner } from "./SecretChatBanner";
import { ScheduledSend } from "./ScheduledSend";
import { ChatSearchPanel, useChatSearchPanel } from "./ChatSearchPanel";
import { DiscoveryHint } from "./DiscoveryHint";
import { useJumpRequest } from "./use-jump-request";
import { useMessageJump } from "./use-message-jump";
import { Popover } from "./Popover";
import { EmojiPickerPanel } from "./EmojiPicker";
import { FlagReportIcon } from "@/components/ui/AppIcons";
import { MusicShareSheet } from "@/components/music/MusicShareSheet";
import { useComposerMediaSend } from "./use-composer-media-send";
import { useMessageSelection } from "./use-message-selection";
import { useChatPopovers } from "./use-chat-popovers";
import { AttachmentComposer } from "./AttachmentComposer";
import { useComposerCaret } from "./use-composer-caret";
import { ComposerActions } from "./ComposerActions";
import { CreatePollModal } from "./CreatePollModal";
import { ReminderSheet } from "./ReminderSheet";
import { ReactionRosterSheet, useReactionRoster } from "./ReactionRosterSheet";
import { useMessageTranslations } from "./use-message-translations";
import { sounds } from "@/lib/sounds";
import { useThreadOpenTone } from "./use-thread-open-tone";
import { useSharedDraft } from "./use-shared-draft";
import { AttachMenu } from "./AttachMenu";
import { StartGameModal } from "@/components/games/StartGameModal";
import {
  MenuGroup,
  MenuItem,
  MessageGroup,
  TypingIndicator,
  dayLabel,
  senderLabel,
} from "./MessageList";
import {
  CheckIcon,
  CopyIcon,
  Dots,
  EditIcon,
  ForwardIcon,
  Paperclip,
  PinIcon,
  ReplyIcon,
  Spinner,
  TrashIcon,
  XMini,
  LinkIcon,
  TranslateIcon,
  TimerIcon,
  } from "./icons";

import { RecorderBar } from "./RecorderBar";
import { usePrefs } from "@/components/providers";
import { type UploadMeta } from "./uploads";
import { useChatUploads } from "./use-chat-uploads";
import { useTimedOpen } from "./use-timed-open";
import { useComposerFocusRequest } from "./use-composer-focus-request";
import { useComposerState } from "./use-composer-state";
import { useComposerAutogrow } from "./use-composer-autogrow";
import { useRecorderHold } from "./use-recorder-hold";
import { establishSecretSession, encryptSecretText } from "@/lib/secret-chat";
import {
  parkUploadInOwnerChat,
  sendUploadToOwnerChat,
  uploadDestination,
} from "./deliver-upload";
import { SecretChatProvider } from "./secret-media";
import { useSecretChatSession } from "@/lib/chat-queries";

export function ChatWindow({
  chatId,
  chat,
  currentUserId,
  onBack,
  onOpenProfile,
  onOpenMemberProfile,
  onSearch,
  focusComposerToken = 0,
  initialDraft,
  onDraftConsumed,
  jumpRequest,
  subHeader,
  focusMode,
  onToggleFocus,
  heroFrom = null,
}: {
  chatId: string;
  chat: ChatSummary | null;
  currentUserId?: string;
  onBack?: () => void;
  onOpenProfile?: (heroFrom?: HeroFrom | null) => void;
  /** Open the profile of a specific person (tapping an @mention in a group). */
  onOpenMemberProfile?: (userId: string) => void;
  /** Put a term into the app's search box (tapping a #hashtag). */
  onSearch?: (term: string) => void;
  /**
   * Bumped to ask for the composer to take focus — the notification "Reply"
   * action deep-links here with the keyboard already wanted. A counter so a
   * second request for the same chat still fires.
   */
  focusComposerToken?: number;
  /**
   * Text to seed the composer with — a message shared from another app (7.7).
   * Consumed once and reported back, so switching conversations does not paste
   * the same thing twice.
   */
  initialDraft?: string;
  onDraftConsumed?: () => void;
  /** Land on one message: what tapping a search result asks for (see use-jump-request). */
  jumpRequest?: { messageId: string; token: number } | null;
  subHeader?: React.ReactNode;
  focusMode?: boolean;
  onToggleFocus?: () => void;
  /** The tapped row's avatar rect — the header avatar grows out of it (7.3). */
  heroFrom?: HeroFrom | null;
}) {
  const {
    data: messages = [],
    isLoading,
    isError,
    error,
    loadOlder,
    hasMoreOlder,
  } = useMessages(chatId, !!chat && chat.type !== "secret");
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Scroll position captured before older rows are prepended. */
  const { data: me } = useMe();
  const t = useT();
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

  const editMessage = useEditMessage(chatId);
  const deleteMessage = useDeleteMessage(chatId);
  const discardMessage = useDiscardMessage(chatId);
  const restoreMessage = useRestoreMessage(chatId);
  const toggleReaction = useToggleReaction(chatId);
  const pinMessage = usePinMessage(chatId);
  const markRead = useMarkChatRead();
  // Download-before-open for timed media: prepare (reveal, clock idle) →
  // download the whole file with live progress → confirm (clock starts).
  const { timedOpening, openTimedFlow, expireTimedLocally, startTimedClock } = useTimedOpen(
    chatId,
    messages
  );

  const { draft, setDraft, draftAttachments, setDraftAttachments, replyTo, setReplyTo,
    editing, setEditing, secretTimer, setSecretTimer } = useComposerState(chatId);
  useSharedDraft(initialDraft, setDraft, onDraftConsumed);
  // Persist the draft across tabs/devices (load on chat change, debounced
  // autosave, flush on leave) without changing the composer's own state shape.
  // The snapshot is the whole composer state — text, quote, staged uploads — so a
  // draft restored on another device comes back as the message it was becoming.
  const loadContext = useLoadMessageContext(chatId);
  const applyLoadedDraft = useCallback(
    (saved: DraftSnapshot) => {
      setDraft(saved.content);
      setDraftAttachments(
        saved.attachments.map<UploadMeta>((a) => ({
          key: a.key ?? "",
          url: a.url,
          type: (a.type || "document") as UploadMeta["type"],
          filename: a.filename ?? "",
          size: a.size ?? 0,
          mimeType: a.mimeType ?? "",
          ...(a.width != null ? { width: a.width } : {}),
          ...(a.height != null ? { height: a.height } : {}),
          ...(a.duration != null ? { duration: a.duration } : {}),
        }))
      );
      if (saved.replyToId) {
        // Restoring a quote re-reads it, so a quoted message that was deleted
        // after the draft was saved simply does not come back as a quote.
        void loadContext(saved.replyToId).then((m) => {
          if (m) setReplyTo(m);
          else setReplyTo(null);
        });
      } else {
        setReplyTo(null);
      }
    },
    [loadContext, setDraft, setDraftAttachments, setReplyTo]
  );
  // Secret chats never autosave drafts: a draft is stored as plaintext on the
  // server, and a secret chat's plaintext must not leave this device. Passing
  // null disables the whole persistence cycle (load and save) for them.
  useDraftPersistence(
    chat?.type === "secret" ? null : chatId,
    { content: draft, replyToId: replyTo?.id ?? null, attachments: draftAttachments },
    applyLoadedDraft
  );
  // The undo window lives on the send mutation (lib/undo-send), so the chat
  // composer and the thread panel's both get it without either one knowing.
  const sendMessage = useSendMessage(chatId, sender, { restoreTo: setDraft, allowOfflineQueue: !!chat && chat.type !== "secret" });
  /** The same handshake, aimed at a chat that is not on screen (deliver-upload.ts). */
  const postMessageToChat = usePostMessageToChat();

  // Typing/recording: who else is active here, and how we announce our own.
  const typingPeople = useTypingIndicator(chatId);
  const { onKeystroke, stopTyping, onActivity } = useActivitySignal(chatId);

  const scrollRef = useRef<HTMLDivElement>(null);
  /*
   * The thread's top edge is the line the mini player docks against, and its
   * width is the width the player takes: the thread already pads its own top by
   * the player's height, so that is where the room is. See use-topbar-height.
   */
  const publishThreadEdge = useTopbarHeight("top");
  const attachScroller = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      publishThreadEdge(node);
    },
    [publishThreadEdge]
  );
  const virtualRef = useRef<{ scrollToMessage: (id: string) => boolean; offsetForMessage: (id: string) => number | null } | null>(null);
  const [listMode, setListMode] = useState({ chatId, full: false });
  const fullList = listMode.chatId === chatId && listMode.full;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const emojiBtnRef = useRef<HTMLButtonElement>(null);
  const attachBtnRef = useRef<HTMLButtonElement>(null);
  // Answering from a notification: the caret goes in the composer (the hook explains when).
  useComposerFocusRequest(focusComposerToken, inputRef);

  /** Messages queued for the "forward to…" picker. */
  const [forwarding, setForwarding] = useState<MessageRow[] | null>(null);
  /** Message whose edit history is open in the modal. */
  const [editHistoryFor, setEditHistoryFor] = useState<MessageRow | null>(null);
  const [reminderMessageId, setReminderMessageId] = useState<string | null>(null);
  /** Index of the highlighted row in the @mention autocomplete. */
  const [mentionIndex, setMentionIndex] = useState(0);
  /** True while a file is being dragged over the thread. */
  const [dragging, setDragging] = useState(false);

  // Popovers: emoji picker, attachment menu, reaction strip, "more" menu.
  // One hook owns all four because at most one may be open at a time.
  const {
    emojiOpen,
    emojiAnchor,
    attachOpen,
    attachAnchor,
    reactionFor,
    reactionAnchor,
    reactionAlign,
    reactionTriggerRef,
    moreFor,
    moreAnchor,
    moreAlign,
    moreTriggerRef,
    closeAll: closeAllPopovers,
    toggleEmoji: toggleEmojiAt,
    toggleAttach: toggleAttachAt,
    toggleReactionFor,
    toggleMoreFor,
  } = useChatPopovers();
  const [musicShareOpen, setMusicShareOpen] = useState(false);
  /** The poll composer. A poll is a message, so it is composed here, not on a page. */
  const [pollOpen, setPollOpen] = useState(false);
  /** The game picker. Same rule: a challenge is a card, so it is composed here. */
  const [gameOpen, setGameOpen] = useState(false);

  const title = chat ? chatTitle(chat) : "Chat";
  const baseSubtitle = headerSubtitle(chat);
  // "typing…"/"recording…" replaces presence while it lasts — strictly newer news.
  const activityText = typingPeople.length ? activityLabel(typingPeople, chat?.type ?? "direct") : null;
  const subtitle: { text: string; online: boolean } | null = activityText
    ? { text: activityText, online: true }
    : baseSubtitle;
  const hasVisibleMessages = messages.some((message) => !message.deletedAt);
  /**
   * The day the newest message belongs to, for the jump pill's "… · Today".
   * A reader scrolled up has lost track of when they are; the pill is already
   * pointing at the newest thing, so it may as well say when that is.
   */


  // Mentions only resolve against real members, matching the server's rule.
  // DMs need no roster: the two usernames present are the only ones possible,
  // and asking the groups API about a DM would 404.
  const isGroupish = chat?.type === "group" || chat?.type === "channel";
  const isChannel = chat?.type === "channel";
  const isSecret = chat?.type === "secret";
  // Secret group chats carry `name` (direct secret chats leave `name` null).
  const isSecretGroup = isSecret && chat?.name !== null && chat?.name !== undefined;
  useEffect(() => {
    const onOpenStartGame = (e: Event) => {
      const detail = (e as CustomEvent<{ chatId?: string }>).detail;
      if (!detail?.chatId || detail.chatId === chatId) setGameOpen(true);
    };
    window.addEventListener("matchat:open-start-game", onOpenStartGame);
    return () => window.removeEventListener("matchat:open-start-game", onOpenStartGame);
  }, [chatId]);
  const secretReady = useSecretChatSession(chatId, isSecret);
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
    [setDraft]
  );

  const {
    selectedIds,
    selectable,
    selectedMessages,
    toggleSelect,
    clearSelection,
    selectOnly,
    selectFromHold,
  } = useMessageSelection(chatId, messages);



  const { highlightedMessageId, clearHighlight, jumpToMessage } = useMessageJump(scrollRef, virtualRef, loadMessageContext);
  // Arrive on a message from outside the thread (a global search result).
  useJumpRequest(jumpRequest, jumpToMessage);
  // The in-chat search box under the header.
  const { open: searchOpen, toggle: toggleSearch, close: closeSearch } = useChatSearchPanel();

  const { atBottom, nearTop, onScroll, stickToBottom, jumpToLatest } = useThreadScroll({
    chatId,
    scrollRef,
  });

  // Auto-scroll on load and when a new message arrives, but only if the user
  // hasn't scrolled up to read history. The typing row is the same height as a
  // short bubble, so it is included — otherwise the indicator would hide below
  // the fold the moment the other person started typing.
  useEffect(() => {
    if (atBottom) stickToBottom();
  }, [messages.length, typingPeople.length, stickToBottom, atBottom]);

  // Read marker and channel views — see components/chat/use-thread-marks.ts.
  useThreadOpenTone(chatId);
  const markReadMutate = markRead.mutate;
  const markReadStable = useCallback(
    (input: { chatId: string; readAt: string }) => markReadMutate(input),
    [markReadMutate]
  );
  const reactionRoster = useReactionRoster();
  const { translations, translatingId, requestTranslate } = useMessageTranslations(
    prefs.language === "fa" ? "en" : "fa"
  );

  useThreadMarks({
    chatId,
    chatType: chat?.type,
    messages,
    atBottom,
    markRead: markReadStable,
  });

  const toggleAttach = () => toggleAttachAt(attachBtnRef.current);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeAllPopovers();
      clearHighlight();
      setReplyTo(null);
      setEditing(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearHighlight, closeAllPopovers, setEditing, setReplyTo]);

  const captureAnchor = useThreadAnchor(messages, scrollRef, virtualRef);
  const fetchOlder = useCallback(async () => {
    if (!scrollRef.current || loadingOlder || !hasMoreOlder) return;
    setLoadingOlder(true);
    try { await loadOlder(() => captureAnchor(chatId)); }
    finally { setLoadingOlder(false); }
  }, [chatId, loadOlder, loadingOlder, hasMoreOlder, captureAnchor]);
  useEffect(() => { if (nearTop) void fetchOlder(); }, [nearTop, fetchOlder]);

  const toggleEmoji = () => toggleEmojiAt(emojiBtnRef.current);

  /**
   * Picked text (an emoji, a sticker's caption word) goes in at the caret and
   * leaves the caret after it. See use-composer-caret.ts.
   */
  const insertIntoDraft = useComposerCaret(inputRef, draft, setDraft);

  // Stable identities: these are handed to the memoized message list, so a new
  // function each render would re-render every bubble.
  const openReaction = useCallback(
    (messageId: string) => {
      toggleReactionFor(
        messageId,
        scrollRef.current?.querySelector<HTMLElement>(`[data-react-trigger="${messageId}"]`) ?? null
      );
    },
    [toggleReactionFor]
  );

  const openMore = useCallback(
    (messageId: string) => {
      toggleMoreFor(
        messageId,
        scrollRef.current?.querySelector<HTMLElement>(`[data-more-trigger="${messageId}"]`) ?? null
      );
    },
    [toggleMoreFor]
  );

  /** Idempotency key for in-flight/retried text sends; cleared on success. */
  const sendAttempt = useRef<{ content: string; key: string; failed: boolean } | null>(null);

  const submit = (effectOverride?: MessageSendEffectId) => {
    const rawContent = draft.trim();
    const content = effectOverride && rawContent ? encodeMessageWithEffect(rawContent, effectOverride) : rawContent;
    const attachments = draftAttachments;
    // A send needs text or a staged attachment; the two travel together as one
    // message, so a photo album with a caption is a single undo window.
    if ((!content && attachments.length === 0) || sendMessage.isPending || editMessage.isPending) return;
    // A secret chat cannot send until the counterpart's key has arrived.
    if (isSecret && secretReady !== "ready") {
      toastInfo("Waiting for the other person's key…");
      return;
    }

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
            closeAllPopovers();
          },
          onError: (err) => console.error("edit failed:", err),
        }
      );
      return;
    }

    // The key is reused only for a retry of the SAME text that already failed. A
    // send that is merely still waiting — sitting in the undo window, or in flight —
    // is not a failed attempt, and a second identical message typed inside the window
    // is a second message, not a replay for the server to swallow. Without the
    // `failed` flag, the delay turns "hey hey" into one "hey".
    const previous = sendAttempt.current;
    const clientKey =
      previous?.failed && previous.content === content ? previous.key : crypto.randomUUID();
    sendAttempt.current = { content, key: clientKey, failed: false };

    // Emptied here rather than on success: with an undo window open the request has
    // not gone out yet, and a composer still holding the text of a send the user
    // has committed to is a composer that invites a second copy of it. `onUndo`
    // puts the text back, so nothing is lost by clearing now.
    setDraft("");
    setReplyTo(null);
    setDraftAttachments([]);
    setSecretTimer(null);
    closeAllPopovers();

    if (isSecret) {
      // Encrypt here, on the device, immediately before the send: the server
      // only ever receives the envelope, and the optimistic row carries the
      // words (secretText) so the bubble paints instantly. Any attachments were
      // sealed when they were uploaded, so they ride along as they are.
      void (async () => {
        try {
          await establishSecretSession(chatId);
          const envelope = content ? await encryptSecretText(chatId, content, isSecretGroup ? "group" : "direct") : null;
          sendMessage.mutate(
            {
              ...(envelope ? { content: envelope, secretText: content } : {}),
              ...(attachments.length
                ? { type: attachments[0].type, attachments }
                : {}),
              // A timer is per message, not a mode: it is consumed by this send
              // and the composer goes back to "stays" for the next one.
              ...(secretTimer != null && attachments.length === 0 ? { timedSeconds: secretTimer } : {}),
              replyToId: replyTo?.id ?? null,
              clientKey,
            },
            {
              onSuccess: () => {
                sendAttempt.current = null;
                haptics.success();
                sounds.send();
                countUsage("message.sent");
                requestAnimationFrame(stickToBottom);
              },
              onError: (err) => {
                sendAttempt.current = { content, key: clientKey, failed: true };
                haptics.error();
                sounds.error();
                console.error("secret send failed:", err);
              },
            }
          );
        } catch (err) {
          sendAttempt.current = { content, key: clientKey, failed: true };
          toastInfo((err as Error)?.message || "Couldn't encrypt the message");
        }
      })();
      return;
    }

    sendMessage.mutate(
      {
        content,
        replyToId: replyTo?.id ?? null,
        // Staged uploads ride the same send as the text: one message, one idempotency
        // key, one undo window. The first attachment names the message's type.
        ...(attachments.length ? { type: attachments[0].type, attachments } : {}),
        clientKey,
      },
      {
        onSuccess: () => {
          sendAttempt.current = null;
          // "It left" — buzz + tone, each on its own switch; neither can fail a send.
          haptics.success();
          sounds.send();
          // 5.10 — a local tally, on the success path only, so a failed send is
          // not counted as use. Nothing here leaves the device.
          countUsage("message.sent");
          setDraft("");
          setReplyTo(null);
          setDraftAttachments([]);
          closeAllPopovers();
          requestAnimationFrame(stickToBottom);
        },
        // The draft is NOT cleared here: the failed bubble offers retry/discard,
        // and keeping the key means either path repeats one attempt.
        onError: (err) => {
          sendAttempt.current = { content, key: clientKey, failed: true };
          haptics.error();
          sounds.error();
          console.error("send failed:", err);
        },
      }
    );
  };

  // Once the server's row for a failed attempt shows up — it landed and only the
  // response was lost, and the poll has since reconciled it into the thread — the
  // attempt is over. Without this, the next "hi" typed by hand would be treated as
  // a replay of the old one and silently dropped, which is a worse bug than the
  // duplicate it prevents.
  useEffect(() => {
    const attempt = sendAttempt.current;
    if (!attempt) return;
    if (messages.some((m) => m.clientKey === attempt.key && !isTempId(m.id))) sendAttempt.current = null;
  }, [messages]);

  // Grow the composer as the draft wraps to multiple lines (capped height),
  // without forcing layouts on every keystroke — see the hook.
  useComposerAutogrow(inputRef, draft);

  /**
   * Calls are not implemented, and saying "coming soon" would be a promise the
   * project cannot currently keep: 1:1 WebRTC needs signalling this stack has
   * no way to deliver (the realtime bus is per-instance and its cross-instance
   * fallback carries no payload) plus a TURN relay, which is unprovisioned.
   * docs/CALLS.md is the design and infrastructure spec. Until that exists, the
   * control states plainly that it is unavailable rather than implying a date.
   */
  const notAvailable = useCallback(
    (what: string) =>
      toastInfo(`${what} aren't available`, {
        description: "This build has no calling infrastructure yet.",
      }),
    []
  );

  const startReply = useCallback((message: MessageRow) => {
    closeAllPopovers();
    setEditing(null);
    setReplyTo(message);
    inputRef.current?.focus();
  }, [closeAllPopovers, setEditing, setReplyTo]);

  // Stable handlers for the (memoised) message list: the draft lives in this
  // component's state, so every keystroke re-renders ChatWindow, and an inline
  // arrow here would re-render every bubble on screen per character typed.
  const holdToSelect = useCallback(
    (m: MessageRow) => { if (selectable) { closeAllPopovers(); selectFromHold(m.id); } else { openMore(m.id); } },
    [selectable, closeAllPopovers, selectFromHold, openMore]
  );
  const openTimed = useCallback((id: string) => void openTimedFlow(id), [openTimedFlow]);

  const startEdit = useCallback((message: MessageRow) => {
    closeAllPopovers();
    setReplyTo(null);
    setEditing(message);
    setDraft(message.content ?? "");
    inputRef.current?.focus();
  }, [closeAllPopovers, setDraft, setEditing, setReplyTo]);

  const clearComposerMode = () => {
    closeAllPopovers();
    setReplyTo(null);
    if (editing) setDraft("");
    setEditing(null);
  };

  // Keyed on `.mutate`, which is stable, not on the mutation object, which is
  // not (React Query returns a new one every render): this callback is a prop
  // of every memoized bubble, and keyed on the object it re-rendered the whole
  // thread per keystroke.
  const toggleReactionMutate = toggleReaction.mutate;
  const reactToMessage = useCallback(
    (messageId: string, emoji: string, isSuper?: boolean) => {
      toggleReactionMutate({ messageId, emoji, isSuper });
      closeAllPopovers();
    },
    [toggleReactionMutate, closeAllPopovers]
  );

  const togglePin = (messageId: string) => {
    const target = messages.find((m) => m.id === messageId);
    if (!target) return;
    pinMessage.mutate({ messageId, pinned: !target.pinnedAt });
    closeAllPopovers();
  };

  /**
   * Send already-uploaded bytes. `batch` is the chat they belong to: optional,
   * because the composer's own paths (a sticker, a shared track, a GIF) are always
   * the chat on screen, while anything that survives an await names it.
   */
  const sendMedia = useCallback(
    (
      attachments: UploadMeta[],
      caption = "",
      timedSeconds: number | null = null,
      batch: { chatId: string; replyToId: string | null } = { chatId, replyToId: replyTo?.id ?? null }
    ) => {
      if (!attachments.length) return;
      const first = attachments[0];

      // Timed/recorded media that outlived its chat: posted into that chat, never
      // parked as a draft where it would lose its timer. See deliver-upload.ts.
      if (uploadDestination(batch, chatId, timedSeconds) === "send") {
        void sendUploadToOwnerChat({
          batch,
          attachments,
          caption,
          timedSeconds,
          isSecret,
          isSecretGroup,
          post: postMessageToChat,
        });
        return;
      }

      if (isSecret) {
        // The BYTES were sealed at upload time; the caption is sealed here, on
        // the device, immediately before the send. A photo with no caption sends
        // no `content` at all rather than an envelope around an empty string.
        void (async () => {
          try {
            await establishSecretSession(chatId);
            const words = caption.trim();
            const envelope = words ? await encryptSecretText(chatId, words, isSecretGroup ? "group" : "direct") : null;
            sendMessage.mutate(
              {
                ...(envelope ? { content: envelope, secretText: words } : {}),
                replyToId: replyTo?.id ?? null,
                type: first.type,
                attachments,
                ...(timedSeconds != null ? { timedSeconds } : {}),
                clientKey: crypto.randomUUID(),
              },
              {
                onSuccess: () => {
                  setDraft("");
                  setReplyTo(null);
                  setEditing(null);
                  closeAllPopovers();
                  requestAnimationFrame(stickToBottom);
                },
                onError: (err) => console.error("secret media send failed:", err),
              }
            );
          } catch (err) {
            console.error(err);
            toastInfo((err as Error)?.message || "Couldn't encrypt the message");
          }
        })();
        return;
      }
      sendMessage.mutate(
        {
          content: caption.trim(),
          replyToId: replyTo?.id ?? null,
          type: first.type,
          attachments,
          // One key per media attempt. A retry of the failed bubble reuses the key
          // stored on that row (see retryMessage); this call is the first attempt.
          clientKey: crypto.randomUUID(),
          // Omit the field entirely for ordinary sends. The schema now accepts
          // null too, but an omitted key keeps the payload honest: `null` and
          // "no timer" are the same thing here and the server normalizes both.
          ...(timedSeconds != null ? { timedSeconds } : {}),
        },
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
    },
    [sendMessage, postMessageToChat, replyTo, closeAllPopovers, stickToBottom, isSecret, isSecretGroup, chatId, setDraft, setEditing, setReplyTo]
  );

  const { sendSticker, sendGif, sendMusicTrack } = useComposerMediaSend({
    isSecret,
    sendMedia,
    sendMessage,
    replyToId: replyTo?.id ?? null,
    onSent: () => {
      setReplyTo(null);
      closeAllPopovers();
      requestAnimationFrame(stickToBottom);
    },
  });

  /*
   * Everything that gets bytes into storage: picking, size checks, photo
   * shrinking, sealing for a secret chat, the upload itself and its progress,
   * and where the result goes (a send for timed media and voice notes, the
   * composer for everything else). See use-chat-uploads.ts.
   */
  const {
    removePendingFile,
    replacePendingFile,
    imageInputRef,
    docInputRef,
    musicInputRef,
    mediaProgress,
    sendingMedia,
    pendingFiles,
    pendingKind,
    pendingCaption,
    pendingTimed,
    setPendingCaption,
    setPendingTimed,
    stageFiles,
    cancelUpload,
    cancelPending,
    sendFiles,
    uploadRecording,
    pickImages,
    pickDocument,
    pickMusic,
  } = useChatUploads({
    chatId,
    secret: isSecret,
    onSendMedia: sendMedia,
    // A finished upload goes where it STARTED: its own chat's draft, or straight
    // into that chat when it carries a timer. See deliver-upload.ts.

    onStaged: (metas, caption, batch) => {
      const destination = uploadDestination(batch, chatId, null);
      if (destination !== "composer") {
        void parkUploadInOwnerChat(batch, metas, caption);
        return;
      }
      setDraftAttachments((prev) => [...prev, ...metas]);
      if (caption.trim()) {
        setDraft((prev) => (prev.trim() ? `${prev}\n${caption.trim()}` : caption.trim()));
      }
      inputRef.current?.focus();
    },
  });

  // An external file may enter anywhere in the window, not only over the chat
  // pane. Dialogs own their own drops; handled pane events are not repeated.
  useEffect(() => {
    const fileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const blocked = () => !!document.querySelector('[role="dialog"][aria-modal="true"]');
    const over = (e: DragEvent) => {
      if (e.defaultPrevented || !fileDrag(e) || blocked()) return;
      e.preventDefault();
      if (!readOnlyChannel) setDragging(true);
    };
    const drop = (e: DragEvent) => {
      if (e.defaultPrevented || !fileDrag(e) || blocked()) return;
      e.preventDefault(); setDragging(false);
      if (!readOnlyChannel && e.dataTransfer?.files.length) void stageFiles(Array.from(e.dataTransfer.files));
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    window.addEventListener("dragover", over); window.addEventListener("drop", drop); window.addEventListener("dragleave", leave);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); window.removeEventListener("dragleave", leave); };
  }, [readOnlyChannel, stageFiles]);

  // The press-and-hold recording gesture and its engine (voice ⇄ video
  // messages). Everything pointer-related lives in the hook; this window only
  // supplies what a capture needs (mic preference, popover teardown, composer
  // availability) and where the finished clip goes.
  const {
    recorderBarRef,
    recordMode,
    setRecordMode,
    recording,
    pendingMode,
    initialStream,
    cancelArmed,
    lockArmed,
    recorderLocked,
    holdStart,
    holdMove,
    holdEnd,
    cancelRecording,
    finishRecording,
    lockFromBar,
  } = useRecorderHold(
    {
      disabled: sendingMedia || !!pendingFiles?.length,
      microphone: prefs.microphone,
      prepare: () => {
        // A real capture is starting: drop the compose keyboard so the
        // mic/permission UI isn't squeezed by it (holding the mic while
        // typing is never intended).
        if (
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          (document.activeElement.tagName === "TEXTAREA" ||
            document.activeElement.tagName === "INPUT")
        ) {
          document.activeElement.blur();
        }
        setDraft("");
      },
      closeAll: closeAllPopovers,
    },
    (mode, blob, durationMs) =>
      // Same rule as the confirm sheet: the recording belongs to the chat it was
      // made in, and a clip that takes a minute to upload can outlast the visit.
      void uploadRecording(mode, blob, durationMs, { chatId, replyToId: replyTo?.id ?? null })
  );

  // Tell the other side while the mic/camera is actually open, not just while
  // the composer is in "starting" state. False is sent even on a fresh mount,
  // but the signal layer ignores it unless we had already announced activity.
  useEffect(() => {
    onActivity("recording", !!recording);
    return () => onActivity("recording", false);
  }, [recording, onActivity]);

  /**
   * Copy a link to one message — no visible UI beyond the menu row.
   *
   * The link is the app's own deep link (`/?chat=…&m=…`), which the shell
   * already understands and now jumps to the bubble. Sealed content is excluded
   * by the caller, not here: a link to a message whose body the server cannot
   * read is a link to something the recipient may not be able to open.
   */
  const copyMessageLink = async (message: MessageRow) => {
    closeAllPopovers();
    const url = new URL(window.location.origin + "/");
    url.searchParams.set("chat", chatId);
    url.searchParams.set("m", message.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      toastInfo("Link copied", { description: "Anyone in this chat can open it." });
    } catch {
      toastBad("Couldn't copy the link");
    }
  };

  const copyMessage = async (message: MessageRow) => {
    closeAllPopovers();
    if (!message.content || message.deletedAt) return;
    await navigator.clipboard.writeText(message.content);
    toastInfo("Message copied");
  };

  /**
   * Copy every selected message as plain text, oldest-first, each prefixed with
   * its author the way a chat export reads. Timed messages never copy — their
   * caption travels with media that is supposed to vanish.
   */
  const copySelected = useCallback(async () => {
    const lines = selectedMessages
      .filter((m) => !m.deletedAt && m.content && !m.timedSeconds)
      .map((m) => `${senderLabel(m)}: ${m.content}`);
    if (lines.length === 0) {
      toastInfo("Nothing to copy");
      return;
    }
    await navigator.clipboard.writeText(lines.join("\n"));
    toastInfo(`${lines.length} ${lines.length === 1 ? "message" : "messages"} copied`);
    clearSelection();
  }, [selectedMessages, clearSelection]);

  /**
   * Timed media cannot leave its chat — forwardMessage refuses it server-side,
   * so the bulk action filters it out up front instead of failing halfway.
   */
  const startBulkForward = useCallback(() => {
    const forwardable = selectedMessages.filter((m) => !m.timedSeconds);
    const skipped = selectedMessages.length - forwardable.length;
    if (forwardable.length === 0) {
      toastInfo("Timed media can't be forwarded");
      return;
    }
    if (skipped > 0) {
      toastInfo(`${skipped} timed ${skipped === 1 ? "message" : "messages"} can't be forwarded`);
    }
    setForwarding(forwardable);
  }, [selectedMessages]);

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
    toastInfo(`${targets.length} ${targets.length === 1 ? "message" : "messages"} deleted`, {
      description: "They're gone for everyone in this chat.",
    });
  }, [selectedMessages, currentUserId, clearSelection, deleteMessage, discardMessage]);

  /** Scroll to a message and flash it, fetching the window around it if needed. */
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
        toastInfo("Couldn't delete that message", { description: (err as Error)?.message });
      },
    });

    // Secret messages can't be restored (the server would have to accept the
    // plaintext back), so no Undo is offered there.
    const canUndo = !isSecret && message.attachments.length === 0 && !!message.content;
    toastInfo("Message deleted", {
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
  }, [closeAllPopovers, deleteMessage, discardMessage, restoreMessage, isSecret]);

  // Same rule as reactToMessage: keyed on the stable `.mutate`, not the object.
  const sendMessageMutate = sendMessage.mutate;
  /**
   * Re-send a message whose send failed (a rejected POST, or a failed upload).
   *
   * Two rules, both about not making things worse:
   *
   *  • the retry carries the SAME `clientKey` the failed row was created with, so
   *    if the first attempt actually reached the server the retry returns that
   *    message instead of adding a second copy for everyone in the chat;
   *  • nothing is attempted while the browser says it is offline. Firing the
   *    request anyway is how a user tapping retry four times queues four writes to
   *    fail again, and it makes the failure land as a 500-shaped error instead of
   *    the honest reason.
   */
  const retryMessage = useCallback((messageId: string) => {
    const message = messages.find((m) => m.id === messageId);
    if (!message) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      toastInfo("Still unsent", { description: "You appear to be offline. Reconnect, then tap the message again." });
      return;
    }
    discardMessage(messageId);
    // A failed secret send holds the plaintext in the cache; re-encrypt it
    // before it goes out again (the server only accepts envelopes there).
    if (isSecret) {
      const plaintext = message.content ?? "";
      void encryptSecretText(chatId, plaintext, isSecretGroup ? "group" : "direct")
        .then((envelope) =>
          sendMessageMutate({
            content: envelope,
            secretText: plaintext,
            replyToId: message.replyToId,
            noUndo: true,
            ...(message.clientKey ? { clientKey: message.clientKey } : {}),
          })
        )
        .catch((err) => toastInfo((err as Error)?.message || "Couldn't encrypt the message"));
      return;
    }
    sendMessageMutate({
      content: message.content ?? "",
      replyToId: message.replyToId,
      noUndo: true,
      // A failed reply retried without its thread link would arrive as a new
      // top-level message — the same content in a different place, which reads as
      // the retry having been ignored.
      ...(message.parentMessageId ? { parentMessageId: message.parentMessageId } : {}),
      ...(message.clientKey ? { clientKey: message.clientKey } : {}),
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
  }, [discardMessage, sendMessageMutate, messages, isSecret, isSecretGroup, chatId]);

  const [reportMessage, setReportMessage] = useState<{ id: string; chatId: string } | null>(null);
  const moreMessage = moreFor ? messages.find((m) => m.id === moreFor) ?? null : null;
  const moreMsgDeleted = moreMessage?.deletedAt ? true : false;

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col bg-canvas"
      role="presentation"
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
      <ChatHeader
        chat={chat}
        title={title}
        subtitle={subtitle}
        onBack={onBack}
        onOpenProfile={onOpenProfile}
        onNotAvailable={notAvailable}
        onSearchInChat={toggleSearch}
        searching={searchOpen}
        focusMode={focusMode}
        onToggleFocus={onToggleFocus}
        heroFrom={heroFrom}
      />
      {subHeader}
      {!isSecret && !searchOpen && !selectable && messages.length > 0 && <DiscoveryHint userId={currentUserId} id="message-actions" text="Hold a message for actions, including reminders. Use More actions on a keyboard or mouse." />}
      {searchOpen && (
        <ChatSearchPanel
          chatId={chatId}
          secret={isSecret}
          direct={chat?.type === "direct"}
          onJump={(messageId) => void jumpToMessage(messageId)}
          onClose={closeSearch}
        />
      )}
      {/* End-to-end-encryption banner, above the pinned strip. Owns the
          verification state and the sheet it opens. */}
      {isSecret && <SecretChatBanner chatId={chatId} peerName={title} ready={secretReady === "ready"} />}

      {pinnedMessage && !selectable && (
        <PinnedBanner
          message={pinnedMessage}
          canUnpin={canPin}
          onOpen={() => void jumpToMessage(pinnedMessage.id)}
          onUnpin={() => togglePin(pinnedMessage.id)}
        />
      )}

      {/* Bulk-selection bar, replacing the pinned banner while it is active. */}
      {selectable && (
        <div className="flex items-center gap-2 border-b border-line/60 bg-panel/80 px-3 py-1.5 backdrop-blur-sm sm:px-6">
          <IconButton label={t("Cancel selection")} onClick={clearSelection}>
            <XMini />
          </IconButton>
          <span className="flex-1 text-[13px] font-semibold text-ink">
            {selectedIds.size} selected
          </span>
          <button
            onClick={copySelected}
            className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-mist transition hover:text-ink"
          >
            <Trans text={"Copy"} />
          </button>
          {!isSecret && (
            <button
              onClick={startBulkForward}
              className="rounded-full bg-accent px-3 py-1.5 text-[13px] font-semibold text-white transition hover:brightness-110"
            >
              <Trans text={"Forward"} />
            </button>
          )}
          {canDeleteSelected && (
            <button
              onClick={deleteSelected}
              className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-danger transition hover:brightness-110"
            >
              <Trans text={"Delete"} />
            </button>
          )}
        </div>
      )}

      {/* Messages */}
      <div
        ref={attachScroller}
        data-thread-scroll="" data-chat-id={chatId}
        onScroll={onScroll}
        className="chat-backdrop min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-[calc(0.75rem+var(--mc-mini-player-h,0px))] sm:px-6"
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
                <span className="sr-only"><Trans text={"Loading earlier messages"} /></span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void fetchOlder()}
                className="rounded-full bg-panel-2 px-3 py-1.5 text-[13px] text-mist transition hover:text-ink"
              >
                <Trans text={"Load earlier messages"} />
              </button>
            )}
          </div>
        )}

        {messages.length > 150 && <button type="button" className="min-h-11 text-xs text-mist" onClick={() => setListMode({ chatId, full: !fullList })}><Trans text={fullList ? "Use efficient message list" : "Show all loaded messages"} /></button>}

        {isError && (
          <div className="mx-auto max-w-md rounded-xl bg-danger/10 px-4 py-3 text-center text-sm text-danger">
            {(error as Error)?.message ?? "Couldn't load messages"}
          </div>
        )}

        {/* Shaped placeholders on a cold open — see components/chat/ThreadSkeleton. */}
        {isLoading && !hasVisibleMessages ? <ThreadSkeleton /> : null}

        {!isLoading && !hasVisibleMessages && <ChatEmptyState chat={chat} />}

        {/*
          The secret-chat scope: it hands every media component below the chat
          id whose session key opens these files, so an attachment marked
          encrypted is decrypted on the way into the player rather than after it.
          Null for an ordinary chat, where nothing is transformed.
        */}
        <SecretChatProvider chatId={isSecret ? chatId : null}>
        <MessageGroup key={chatId}
          scrollRef={scrollRef} virtualRef={virtualRef} virtualize={messages.length > 150 && !fullList}
          messages={messages}
          currentUserId={currentUserId}
          group={chat?.type === "group"}
          secret={isSecret}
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
          onStartReply={startReply}
          onLongPressSelect={holdToSelect}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onToggleReactionPicker={openReaction}
          onToggleMoreMenu={openMore}
          onReact={reactToMessage}
          onShowReactors={reactionRoster.open}
          translations={translations}
          onJumpToMessage={jumpToMessage}
          onRetryMessage={retryMessage}
          onOpenTimed={openTimed}
          onTimedExpired={expireTimedLocally}
          onStartTimed={startTimedClock}
          timedOpening={timedOpening}
          othersReadAt={chat?.othersReadAt ?? null}
          receiptsVisible={chat?.receiptsVisible ?? false}
        />
        </SecretChatProvider>
        {activityText ? (
          <TypingIndicator
            label={activityText}
            showAvatar={!!chat?.peer || chat?.type === "group"}
            avatarLabel={title}
            avatarSrc={chat?.peer?.image ?? null}
          />
        ) : null}
      </div>

      {!atBottom && hasVisibleMessages ? (
        <JumpToLatest
          onJump={jumpToLatest}
          // Both facts on one control: where to go, and which day you land in.
          day={dayLabel(messages[messages.length - 1]!.createdAt)}
        />
      ) : null}

      <ReactionRosterSheet messageId={reactionRoster.messageId} onClose={reactionRoster.close} />

      {/* Reaction picker — portal, viewport clamped (never overflows) */}
      <Popover
        open={!!reactionFor && !!reactionAnchor}
        anchor={reactionAnchor}
        onClose={closeAllPopovers}
        triggerRef={reactionTriggerRef}
        closeOnScrollEls={[scrollRef]}
        alignX={reactionAlign}
        preferY="auto"
        width={392}
        zIndex={70}
      >
        <EmojiPickerPanel
          onPick={(char) => reactionFor && reactToMessage(reactionFor, char)}
          onPickSuper={(char) => reactionFor && reactToMessage(reactionFor, char, true)}
          quick={QUICK_REACTIONS}
          recentKind="reaction"
          bodyHeight="min(52vh, 420px)"
          placeholder={t("Search emoji")}
        />
      </Popover>

      {/* More / actions menu — portal, viewport clamped */}
      <Popover
        open={!!moreFor && !!moreAnchor && !!moreMessage}
        anchor={moreAnchor}
        onClose={() => {
          closeAllPopovers();
        }}
        triggerRef={moreTriggerRef}
        closeOnScrollEls={[scrollRef]}
        alignX={moreAlign}
        preferY="auto"
        width={200}
        zIndex={70}
      >
        <div className="max-h-[min(70vh,32rem)] overflow-y-auto rounded-2xl border border-line/60 bg-pop/90 p-1 shadow-pop backdrop-blur-sm">
          {moreMessage && (
            <MenuGroup>
              <MenuItem icon={<ReplyIcon />} onClick={() => moreMessage && startReply(moreMessage)}>
                <Trans text={"Reply"} />
              </MenuItem>
              {/* Timed media is unforwardable (the server refuses it too) and
                  its caption is part of the sealed content — neither action is
                  even offered for it. Secret messages are ciphertext on the
                  server and cannot leave the chat either. */}
              {!moreMsgDeleted && !moreMessage.timedSeconds && !isSecret && (
                <MenuItem
                  icon={<ForwardIcon />}
                  onClick={() => {
                    closeAllPopovers();
                    if (moreMessage) setForwarding([moreMessage]);
                  }}
                >
                  <Trans text={"Forward"} />
                </MenuItem>
              )}
              {!moreMsgDeleted && (moreMessage.timedSeconds || isSecret) && (
                <div className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-start text-xs text-mist">
                  <span className="shrink-0 opacity-70">
                    <ForwardIcon />
                  </span>
                  {moreMessage.timedSeconds ? "Timed media can't be forwarded or copied" : "Secret messages can't be forwarded"}
                </div>
              )}
              {/*
               * 7.14 — translate the one message you cannot read, in place.
               * Only for real text (no deleted bodies, no timed media), and only
               * for somebody else's: your own words need no translation.
               */}
              {!moreMsgDeleted && !isSecret && !!moreMessage.content && !moreMessage.timedSeconds &&
                moreMessage.senderId !== currentUserId && (
                  <MenuItem
                    icon={<TranslateIcon />}
                    onClick={() => moreMessage && void requestTranslate(moreMessage)}
                  >
                    {translations[moreMessage.id] ? (
                      <Trans text="Show original" />
                    ) : translatingId === moreMessage.id ? (
                      <Trans text="Translating…" />
                    ) : (
                      <Trans text="Translate" />
                    )}
                  </MenuItem>
                )}
              {!moreMsgDeleted && moreMessage.content && !moreMessage.timedSeconds && (
                <MenuItem icon={<CopyIcon />} onClick={() => moreMessage && copyMessage(moreMessage)}>
                  <Trans text={"Copy text"} />
                </MenuItem>
              )}
              {/* Timed media and secret content get no link: their body is
                  either sealed or does not outlive the viewer. */}
              {!moreMsgDeleted && !moreMessage.pending && !moreMessage.timedSeconds && !isSecret && (
                <MenuItem icon={<TimerIcon size={16} />} onClick={() => { setReminderMessageId(moreMessage.id); closeAllPopovers(); }}>
                  <Trans text="Remind me" />
                </MenuItem>
              )}
              {!moreMsgDeleted && !moreMessage.timedSeconds && !isSecret && (
                <MenuItem icon={<LinkIcon />} onClick={() => moreMessage && copyMessageLink(moreMessage)}>
                  <Trans text={"Copy link"} />
                </MenuItem>
              )}
              {!moreMsgDeleted && moreMessage.content && !!moreMessage.editedAt && !moreMessage.timedSeconds && (
                <MenuItem
                  icon={<EditIcon />}
                  onClick={() => {
                    closeAllPopovers();
                    if (moreMessage) setEditHistoryFor(moreMessage);
                  }}
                >
                  <Trans text={"Edit history"} />
                </MenuItem>
              )}
              {!moreMsgDeleted && (
                <MenuItem
                  icon={<CheckIcon />}
                  onClick={() => {
                    const id = moreMessage?.id;
                    closeAllPopovers();
                    if (id) selectOnly(id);
                  }}
                >
                  <Trans text={"Select"} />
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
              {!moreMsgDeleted && !moreMessage.timedSeconds && !moreMessage.pending && moreMessage.senderId !== currentUserId && (
                <MenuItem icon={<FlagReportIcon size={15} />} danger onClick={() => {
                  setReportMessage({ id: moreMessage.id, chatId });
                  closeAllPopovers();
                }}><Trans text={"Report message"} /></MenuItem>
              )}
              {moreMessage.senderId === currentUserId && !moreMsgDeleted && !isSecret && (
                <MenuItem icon={<EditIcon />} onClick={() => moreMessage && startEdit(moreMessage)}>
                  <Trans text={"Edit"} />
                </MenuItem>
              )}
              {moreMessage.senderId === currentUserId && !moreMsgDeleted && (
                <MenuItem icon={<TrashIcon />} danger onClick={() => moreMessage && requestDelete(moreMessage)}>
                  <Trans text={"Delete"} />
                </MenuItem>
              )}
            </MenuGroup>
          )}
        </div>
      </Popover>
      <ReminderSheet messageId={reminderMessageId} onClose={() => setReminderMessageId(null)} />
      <ReportDialog targetId={reportMessage?.chatId === chatId ? reportMessage.id : null} onClose={() => setReportMessage(null)} />
      {/* Drag-and-drop target hint */}
      {dragging && !readOnlyChannel && (
        <div data-file-drop-overlay="" className="pointer-events-none fixed inset-3 z-[55] flex items-center justify-center rounded-2xl border-2 border-dashed border-accent/70 bg-accent/10 backdrop-blur-sm">
          <span className="rounded-full bg-panel/90 px-5 py-2.5 text-[14px] font-semibold text-ink shadow-modal backdrop-blur-sm">
            <Trans text={"Drop files to attach"} />
          </span>
        </div>
      )}
      {/* Confirm-and-caption sheet for staged files */}
      {pendingFiles && pendingFiles.length > 0 && (
        <AttachmentComposer
          files={pendingFiles}
          caption={pendingCaption}
          timedSeconds={pendingTimed}
          onCaptionChange={setPendingCaption}
          onTimedChange={setPendingTimed}
          onRemove={removePendingFile}
          onReplace={replacePendingFile}
          onCancel={cancelPending}
          onSend={() => {
            const files = pendingFiles;
            const kind = pendingKind;
            const caption = pendingCaption;
            const timed = pendingTimed;
            /*
             * The chat and the reply target are pinned HERE, when the user commits
             * to the upload, and travel with it. A large file can take minutes; if
             * they move on in the meantime, the batch decides where the bytes are
             * posted — not whichever conversation happens to be open when the last
             * one lands.
             */
            const batch = { chatId, replyToId: replyTo?.id ?? null };
            cancelPending();
            void sendFiles(files, kind, caption, timed, batch);
          }}
        />
      )}

      
      {musicShareOpen ? (
        <MusicShareSheet
          open={musicShareOpen}
          onClose={() => setMusicShareOpen(false)}
          onPickFile={() => pickMusic()}
          onPickTrack={sendMusicTrack}
        />
      ) : null}

      {/*
        A poll is created in its own sheet rather than inline in the composer:
        a question and up to ten options do not fit in a one-line box, and the
        draft textarea is for a message, not for a form. On success the new
        bubble is scrolled to and highlighted — the poll was just sent, so it
        should be the thing on screen.
      */}
      <CreatePollModal
        open={pollOpen}
        chatId={chatId}
        onClose={() => setPollOpen(false)}
        onCreated={(result) => {
          setPollOpen(false);
          void jumpToMessage(result.messageId);
        }}
      />

      {/* The game picker decides its own eligibility (direct chat, known peer). */}
      <StartGameModal
        open={gameOpen}
        chat={chat}
        onClose={() => setGameOpen(false)}
        onJump={(messageId) => { setGameOpen(false); void jumpToMessage(messageId); }}
      />

      <ForwardModal
        open={!!forwarding && forwarding.length > 0}
        onClose={() => setForwarding(null)}
        messages={forwarding ?? []}
        currentUserId={currentUserId}
        onForwarded={() => clearSelection()}
      />

      <EditHistoryModal
        open={!!editHistoryFor}
        onClose={() => setEditHistoryFor(null)}
        message={editHistoryFor}
        canRestore={!!editHistoryFor && editHistoryFor.senderId === currentUserId}
      />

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
            <Trans text={"Channel"} />
          </span>
          <Trans text={"Only the owner can post — you can read and react."} />
        </div>
      )}
      {/* @mention autocomplete, anchored just above the composer. */}
      {mentionSuggestions.length > 0 && !readOnlyChannel && (
        <div className="relative z-20 px-2 sm:px-4">
          <ul
            role="listbox"
            aria-label={t("Mention someone")}
            className="mb-1 overflow-hidden rounded-2xl border border-line/60 bg-pop/90 shadow-pop backdrop-blur-sm"
          >
            {mentionSuggestions.map((m, i) => (
              <li key={m.userId}>
                <button
                  role="option"
                  aria-selected={i === mentionIndex}
                  onClick={() => applyMention(m.username)}
                  onMouseEnter={() => setMentionIndex(i)}
                  className={`flex w-full items-center gap-2.5 px-3 py-2 text-start transition-colors ${
                    i === mentionIndex ? "bg-hover-2" : "hover:bg-hover"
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
          <div className="mb-1.5 flex items-center gap-3 rounded-2xl border border-line/60 bg-pop/90 px-3 py-2 shadow-sm backdrop-blur-sm">
            <UploadRing fraction={mediaProgress.fraction} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm text-ink">{mediaProgress.label}</span>
                <span className="shrink-0 text-xs tabular-nums text-mist">
                  {mediaProgress.total > 1 ? `${mediaProgress.index + 1}/${mediaProgress.total} · ` : ""}
                  {Math.round(mediaProgress.fraction * 100)}%
                </span>
              </span>
              <span className="mt-1 block h-1 overflow-hidden rounded-full bg-pressed">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-150 ease-out"
                  style={{ width: `${Math.max(3, mediaProgress.fraction * 100)}%` }}
                />
              </span>
            </span>
            <button
              type="button"
              onClick={cancelUpload}
              aria-label={t("Cancel upload")}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
            >
              <XGlyphMini />
            </button>
          </div>
        )}

        <UndoSendBar
          pending={sendMessage.undoPending}
          onUndo={sendMessage.undoSend}
          onSendNow={sendMessage.sendUndoNow}
        />

        {/*
          4.7 — the reply quote, the attachment chips and the edit state were
          three separately-designed cards stacked above the input. One surface
          now carries all three, and the chips are a count until there is
          something to remove.
        */}
        <ComposerStatusStrip
          editing={editing as never}
          replyTo={replyTo as never}
          attachments={draftAttachments}
          onCancel={clearComposerMode}
          onRemoveAttachment={(index) =>
            setDraftAttachments((prev) => prev.filter((_, idx) => idx !== index))
          }
        />

        {isSecret && secretTimer != null && <div className="mb-1 flex items-center gap-2 text-xs text-danger" role="status">
          <span>{t("Self-destruct timer")}: {secretTimer}s</span>
          <button type="button" onClick={() => setSecretTimer(null)} className="font-semibold underline">{t("Clear")}</button>
        </div>}

        {/* Emoji picker (composer insert) */}
        <Popover
          open={emojiOpen && !!emojiAnchor}
          anchor={emojiAnchor}
          onClose={() => {
            closeAllPopovers();
          }}
          triggerRef={emojiBtnRef}
          alignX="start"
          preferY="above"
          width={416}
          zIndex={65}
        >
          <EmojiPickerPanel
            // At the caret, not at the end: the picker is usable while a message
            // is half-written now, and an emoji belongs where the person is.
            onPick={(char) => insertIntoDraft(char)}
            quick={QUICK_REACTIONS}
            recentKind="emoji"
            onPickSticker={sendSticker}
            onPickGif={sendGif}
            bodyHeight="min(46vh, 400px)"
          />
        </Popover>

        {/* In-browser voice / video-message recorder (hold-to-record) */}
        {recording && (
          <div className="mb-1.5">
            <RecorderBar
              ref={recorderBarRef}
              mode={recording}
              initialStream={initialStream}
              onCancel={cancelRecording}
              // The bar finalized the clip: the hook resets the gesture (lock
              // included) and hands the blob to the upload flow.
              onSend={(blob, duration) => {
                if (recording) finishRecording(recording, blob, duration);
              }}
              onLock={lockFromBar}
              locked={recorderLocked}
              cancelArmed={cancelArmed}
            />
          </div>
        )}
        {!recording && pendingMode && (
          <div className="mb-1.5">
            <div className="modal-in flex items-center gap-2 rounded-full border border-line bg-pop/95 px-3 py-1.5 shadow-lg backdrop-blur-sm">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-danger" />
              </span>
              <span className="text-xs font-medium text-ink">
                {pendingMode === "video_message" ? "Video message" : "Voice message"} — hold to record
              </span>
            </div>
          </div>
        )}

        {/* Hidden file inputs driven by the attach menu */}
        <HiddenFileInputs imageInputRef={imageInputRef} docInputRef={docInputRef} musicInputRef={musicInputRef} onFiles={stageFiles} />

        <AttachMenu
          open={attachOpen}
          anchor={attachAnchor}
          triggerRef={attachBtnRef}
          onClose={closeAllPopovers}
          onPhoto={pickImages}
          onRecordVideo={() => setRecordMode("video_message")}
          onDocument={pickDocument}
          onMusic={() => setMusicShareOpen(true)}
          onPoll={isSecret ? undefined : () => setPollOpen(true)}
          onGame={chat?.type === "direct" && chat.peer ? () => setGameOpen(true) : undefined}
          onSchedule={!isSecret ? () => window.dispatchEvent(new CustomEvent("matchat:open-scheduled", { detail: chatId })) : undefined}
          onTimer={isSecret ? () => {
            const options = TIMED_MEDIA_OPTIONS as readonly number[];
            const at = secretTimer == null ? -1 : options.indexOf(secretTimer);
            setSecretTimer(at >= options.length - 1 ? null : options[at + 1]);
          } : undefined}
          timerSeconds={secretTimer}
        />

        {!isSecret && (
          <SlashCommandPalette
            chatId={chatId}
            draft={draft}
            setDraft={setDraft}
            onOpenMusic={() => setMusicShareOpen(true)}
            onOpenPoll={() => setPollOpen(true)}
            onOpenGame={chat?.type === "direct" && chat.peer ? () => setGameOpen(true) : undefined}
          />
        )}

        {/*
          4.5 — one bar, one shadow token, one radius.
          The elevation used to change SHAPE on focus (shadow-composer, then
          shadow-lg), so the bar visibly jumped when you clicked into it, and
          the radius was a literal 24px that matched nothing else on screen.
          Focus is now a ring and a border, and the elevation never moves.
        */}
        <div className="flex items-center gap-1.5 rounded-[var(--radius-md)] border border-line/80 bg-panel-2/90 px-2 py-1.5 shadow-composer backdrop-blur-sm transition-colors focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/20">
          {!isSecret && <ScheduledSend menuTrigger returnFocusRef={attachBtnRef} chatId={chatId} getDraft={() => draft}
            replyToId={replyTo?.id ?? null} onScheduled={() => { setDraft(""); setReplyTo(null); }} />}
          <button
            ref={attachBtnRef}
            onClick={toggleAttach}
            disabled={sendingMedia || !!recording}
            aria-label={t("Attach and send files")}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
              attachOpen ? "bg-hover-2 text-accent" : "text-mist hover:bg-hover-2 hover:text-ink"
            }`}
          >
            {sendingMedia ? <Spinner className="h-5 w-5" /> : <Paperclip />}
          </button>

          <textarea
            ref={inputRef}
            data-composer={chatId}
            dir="auto"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // Announce typing only for real content: clearing the box or
              // pasting nothing should not light up the other side.
              if (e.target.value.trim()) onKeystroke();
              else stopTyping();
              if (e.target.value.trim() && emojiOpen) {
                // Don't let the picker hover over an actively typed message.
                closeAllPopovers();
              }
            }}
            onPaste={(e) => {
              // Pasting a screenshot should attach it, not silently do nothing.
              // In a secret chat the pasted bytes are sealed before upload, the
              // same as a picked file — nothing about the paste changes.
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
            placeholder={t("Message")}
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label={t("Message")}
            className="mc-chat-text composer-field max-h-[132px] min-w-0 flex-1 resize-none self-center overflow-y-auto bg-transparent px-1 py-[9px] leading-snug text-ink placeholder:text-fog"
          />

          <ComposerActions
            emojiBtnRef={emojiBtnRef}
            emojiOpen={emojiOpen}
            onToggleEmoji={toggleEmoji}
            emojiDisabled={sendingMedia || !!recording || !!pendingMode}
            hasContent={!!draft.trim() || draftAttachments.length > 0}
            onSend={() => submit()}
            onSendWithEffect={(fx) => submit(fx)}
            sendDisabled={sendMessage.isPending || editMessage.isPending}
            editing={!!editing}
            recording={!!recording}
            recordMode={recordMode}
            lockArmed={lockArmed}
            cancelArmed={cancelArmed}
            recorderDisabled={sendingMedia || !!pendingFiles?.length}
            onHoldStart={holdStart}
            onHoldMove={holdMove}
            onHoldEnd={holdEnd}
          />
        </div>
      </div>
    </div>
  );
}

/** A sensible filename for a browser-recorded clip, matching the real MIME. */
