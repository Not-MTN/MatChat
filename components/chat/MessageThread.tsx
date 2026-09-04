"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { MessageReaction, MessageRow, ReactionMap } from "@/lib/chat-format";
import { canEdit, isDeleted } from "@/lib/chat-format";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import { Avatar } from "@/components/ui/Avatar";
import { ReactionBar } from "@/components/chat/ReactionBar";
import { ReactionChips } from "@/components/chat/ReactionChips";
import {
  CopyIcon,
  MessageMenu,
  PencilIcon,
  ReplyIcon,
  TrashIcon,
  type MessageAction,
} from "@/components/chat/MessageMenu";

/** Same-sender messages closer together than this join one visual cluster. */
const BURST_GAP_MINUTES = 8;
/** Emoji sent by a double-tap / double-click on a bubble. */
const DOUBLE_TAP_REACTION = "❤️";

interface RowMeta {
  message: MessageRow;
  mine: boolean;
  first: boolean;
  last: boolean;
  dayChanged: boolean;
}

/**
 * Turn a flat message list into rendering metadata.
 *
 * Pulled out of the component so the grouping rules — which decide where every
 * bubble sits, how it is rounded and which one carries the avatar — are one
 * readable pass instead of six index lookups scattered through JSX.
 */
export function buildRows(messages: MessageRow[], currentUserId?: string): RowMeta[] {
  const isMine = (m: MessageRow) => (currentUserId ? m.senderId === currentUserId : false);
  const minutesBetween = (a: MessageRow, b: MessageRow) =>
    Math.abs(new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()) / 60_000;

  return messages.map((message, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const mine = isMine(message);

    const dayChanged = !prev || dayKey(prev.createdAt) !== dayKey(message.createdAt);

    // A reply always starts its own cluster: it carries a quote header, so
    // gluing it to the bubble above would read as part of that message.
    const joinsPrev =
      !!prev &&
      !dayChanged &&
      !message.replyTo &&
      prev.senderId === message.senderId &&
      isMine(prev) === mine &&
      minutesBetween(prev, message) <= BURST_GAP_MINUTES;

    const joinsNext =
      !!next &&
      !next.replyTo &&
      dayKey(next.createdAt) === dayKey(message.createdAt) &&
      next.senderId === message.senderId &&
      isMine(next) === mine &&
      minutesBetween(message, next) <= BURST_GAP_MINUTES;

    return { message, mine, first: !joinsPrev, last: !joinsNext, dayChanged };
  });
}

export function MessageThread({
  messages,
  currentUserId,
  showAvatars,
  avatarLabel,
  avatarSrc,
  reactions,
  onToggleReaction,
  onReply,
  onEdit,
  onDelete,
  editingId,
  onStartEdit,
  onCancelEdit,
  highlightId,
  onJumpTo,
}: {
  messages: MessageRow[];
  currentUserId?: string;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactions: ReactionMap;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onReply: (message: MessageRow) => void;
  onEdit: (messageId: string, content: string) => void;
  onDelete: (message: MessageRow) => void;
  editingId: string | null;
  onStartEdit: (message: MessageRow) => void;
  onCancelEdit: () => void;
  /** Briefly flashed after jumping to a quoted message. */
  highlightId: string | null;
  onJumpTo: (messageId: string) => void;
}) {
  const rows = buildRows(messages, currentUserId);
  const [barFor, setBarFor] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);

  return (
    <div className="thread">
      {rows.map((row) => (
        <React.Fragment key={row.message.id}>
          {row.dayChanged && <DayPill iso={row.message.createdAt} />}
          <MessageRowView
            row={row}
            currentUserId={currentUserId}
            showAvatars={showAvatars}
            avatarLabel={avatarLabel}
            avatarSrc={avatarSrc}
            reactions={reactions[row.message.id] ?? EMPTY}
            barOpen={barFor === row.message.id}
            onOpenBar={() => setBarFor(row.message.id)}
            onCloseBar={() => setBarFor((cur) => (cur === row.message.id ? null : cur))}
            menuOpen={menuFor === row.message.id}
            onOpenMenu={() => setMenuFor(row.message.id)}
            onCloseMenu={() => setMenuFor((cur) => (cur === row.message.id ? null : cur))}
            onToggleReaction={(emoji) => onToggleReaction(row.message.id, emoji)}
            onReply={() => onReply(row.message)}
            onDelete={() => onDelete(row.message)}
            isEditing={editingId === row.message.id}
            onStartEdit={() => onStartEdit(row.message)}
            onCancelEdit={onCancelEdit}
            onSubmitEdit={(content) => onEdit(row.message.id, content)}
            highlighted={highlightId === row.message.id}
            onJumpTo={onJumpTo}
          />
        </React.Fragment>
      ))}
    </div>
  );
}

const EMPTY: MessageReaction[] = [];

function MessageRowView({
  row,
  currentUserId,
  showAvatars,
  avatarLabel,
  avatarSrc,
  reactions,
  barOpen,
  onOpenBar,
  onCloseBar,
  menuOpen,
  onOpenMenu,
  onCloseMenu,
  onToggleReaction,
  onReply,
  onDelete,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  highlighted,
  onJumpTo,
}: {
  row: RowMeta;
  currentUserId?: string;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactions: MessageReaction[];
  barOpen: boolean;
  onOpenBar: () => void;
  onCloseBar: () => void;
  menuOpen: boolean;
  onOpenMenu: () => void;
  onCloseMenu: () => void;
  onToggleReaction: (emoji: string) => void;
  onReply: () => void;
  onDelete: () => void;
  isEditing: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSubmitEdit: (content: string) => void;
  highlighted: boolean;
  onJumpTo: (messageId: string) => void;
}) {
  const { message, mine, first, last } = row;
  const bubbleRef = useRef<HTMLDivElement>(null);
  const deleted = isDeleted(message);
  const longPress = useLongPress(onOpenMenu, deleted);

  const showAvatar = showAvatars && !mine && last;
  const editable = canEdit(message, currentUserId);

  const actions: MessageAction[] = [];
  if (!deleted) {
    actions.push({ id: "reply", label: "Reply", icon: <ReplyIcon />, onSelect: onReply });
    if (message.content) {
      actions.push({
        id: "copy",
        label: "Copy text",
        icon: <CopyIcon />,
        onSelect: () => {
          navigator.clipboard
            ?.writeText(message.content ?? "")
            .then(() => toast.success("Copied to clipboard"))
            .catch(() => toast.error("Couldn't copy"));
        },
      });
    }
    if (editable) {
      actions.push({ id: "edit", label: "Edit", icon: <PencilIcon />, onSelect: onStartEdit });
    }
    if (mine) {
      actions.push({
        id: "delete",
        label: "Delete",
        icon: <TrashIcon />,
        onSelect: onDelete,
        danger: true,
      });
    }
  }

  return (
    <div
      id={`message-${message.id}`}
      className={`msg-row ${mine ? "is-mine" : "is-theirs"} ${first ? "starts-cluster" : ""} ${
        barOpen || menuOpen ? "is-active" : ""
      } ${highlighted ? "is-highlighted" : ""}`}
    >
      {!mine && (
        <div className="msg-avatar">
          {showAvatar && <Avatar label={avatarLabel ?? "?"} src={avatarSrc} size={28} />}
        </div>
      )}

      <div className="msg-col">
        <div className="msg-bubble-line">
          <div
            ref={bubbleRef}
            role="button"
            tabIndex={0}
            aria-haspopup="dialog"
            aria-expanded={barOpen || menuOpen}
            onDoubleClick={() => !deleted && onToggleReaction(DOUBLE_TAP_REACTION)}
            onContextMenu={(e) => {
              if (deleted) return;
              e.preventDefault();
              onOpenMenu();
            }}
            onKeyDown={(e) => {
              if (deleted || isEditing) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenMenu();
              }
            }}
            {...longPress}
            className={`bubble ${mine ? "bubble-out" : "bubble-in"} ${first ? "is-first" : ""} ${
              last ? "is-last" : ""
            } ${deleted ? "is-deleted" : ""} ${isEditing ? "is-editing" : ""}`}
          >
            {/* Quoted message this one replies to. */}
            {message.replyTo && (
              <button
                type="button"
                onClick={() => onJumpTo(message.replyTo!.id)}
                className="bubble-quote"
              >
                <span className="bubble-quote-name">
                  {message.replyTo.senderName ?? "Message"}
                </span>
                <span className="bubble-quote-text">
                  {message.replyTo.deleted
                    ? "This message was deleted"
                    : message.replyTo.content}
                </span>
              </button>
            )}

            {deleted ? (
              <p className="bubble-text bubble-tombstone">
                <TombstoneIcon />
                This message was deleted
              </p>
            ) : isEditing ? (
              <InlineEditor
                initial={message.content ?? ""}
                onCancel={onCancelEdit}
                onSubmit={onSubmitEdit}
              />
            ) : (
              <p className="bubble-text">
                {message.content}
                <span className="bubble-time-spacer" aria-hidden>
                  {formatTime(message.createdAt)}
                  {message.editedAt ? " edited" : ""}
                  {mine ? "  " : ""}
                </span>
              </p>
            )}

            {!isEditing && (
              <span className="bubble-meta">
                {message.editedAt && !deleted && <span className="bubble-edited">edited</span>}
                <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                {mine && !deleted && <CheckIcon />}
              </span>
            )}
          </div>

          {!deleted && !isEditing && (
            <div className="msg-hover-actions">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (barOpen) onCloseBar();
                  else onOpenBar();
                }}
                aria-label="React to message"
                className="msg-react-btn"
              >
                <SmileIcon />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (menuOpen) onCloseMenu();
                  else onOpenMenu();
                }}
                aria-label="Message actions"
                className="msg-react-btn"
              >
                <DotsIcon />
              </button>
            </div>
          )}
        </div>

        <ReactionChips reactions={reactions} mine={mine} onToggle={onToggleReaction} />
      </div>

      <ReactionBar
        open={barOpen}
        anchorRef={bubbleRef}
        onClose={onCloseBar}
        onPick={onToggleReaction}
        active={reactions}
      />

      <MessageMenu
        open={menuOpen}
        anchorRef={bubbleRef}
        onClose={onCloseMenu}
        actions={actions}
        align={mine ? "end" : "start"}
      />
    </div>
  );
}

/**
 * Edit a message in place inside its own bubble.
 *
 * Editing where the message already sits — rather than in a modal or by
 * hijacking the composer — keeps the surrounding conversation visible, which is
 * the whole reason you are editing.
 */
function InlineEditor({
  initial,
  onCancel,
  onSubmit,
}: {
  initial: string;
  onCancel: () => void;
  onSubmit: (content: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Focus and place the caret at the end when the editor appears.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  const submit = () => {
    const next = value.trim();
    if (!next || next === initial.trim()) {
      onCancel();
      return;
    }
    onSubmit(next);
  };

  return (
    <div className="bubble-editor">
      <textarea
        ref={ref}
        value={value}
        maxLength={MAX_MESSAGE_LENGTH}
        aria-label="Edit message"
        onChange={(e) => {
          setValue(e.target.value);
          e.target.style.height = "0px";
          e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        className="bubble-editor-input"
      />
      <div className="bubble-editor-actions">
        <span className="bubble-editor-hint">Enter to save · Esc to cancel</span>
        <button type="button" onClick={onCancel} className="bubble-editor-btn">
          Cancel
        </button>
        <button type="button" onClick={submit} className="bubble-editor-btn is-primary">
          Save
        </button>
      </div>
    </div>
  );
}

/**
 * Long-press to open the message menu on touch devices.
 *
 * Cancels on move (so scrolling the thread never triggers it) and suppresses
 * the click that would otherwise follow the press.
 */
function useLongPress(onLongPress: () => void, disabled = false, delay = 420) {
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const clear = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    origin.current = null;
  }, []);

  return {
    onPointerDown: (e: React.PointerEvent) => {
      // Mouse users get the hover buttons and right-click; this is for touch.
      if (disabled || e.pointerType === "mouse") return;
      fired.current = false;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        navigator.vibrate?.(8);
        onLongPress();
      }, delay);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const start = origin.current;
      if (!start) return;
      if (Math.abs(e.clientX - start.x) > 10 || Math.abs(e.clientY - start.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onClick: (e: React.MouseEvent) => {
      if (fired.current) {
        e.preventDefault();
        e.stopPropagation();
        fired.current = false;
      }
    },
  };
}

export function dayKey(iso: string): string {
  return new Date(iso).toDateString();
}

export function dayLabel(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function DayPill({ iso }: { iso: string }) {
  return (
    <div className="day-pill-row">
      <span className="day-pill">{dayLabel(iso)}</span>
    </div>
  );
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function CheckIcon() {
  return (
    <svg className="bubble-check" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 7 9.2 16 5 11.8" />
      <path d="M22 7l-8.8 9" opacity="0.75" />
    </svg>
  );
}
function SmileIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
      <path d="M9 9.5h.01M15 9.5h.01" strokeWidth="2.6" />
    </svg>
  );
}
function DotsIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}
function TombstoneIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.6 5.6 12.8 12.8" />
    </svg>
  );
}
