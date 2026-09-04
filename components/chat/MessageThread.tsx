"use client";
import React, { useCallback, useRef, useState } from "react";
import type { MessageReaction, MessageRow, ReactionMap } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { ReactionBar } from "@/components/chat/ReactionBar";
import { ReactionChips } from "@/components/chat/ReactionChips";

/** Same-sender messages closer together than this join one visual cluster. */
const BURST_GAP_MINUTES = 8;
/** Emoji sent by a double-tap / double-click on a bubble. */
const DOUBLE_TAP_REACTION = "❤️";

interface RowMeta {
  message: MessageRow;
  mine: boolean;
  /** First bubble of a cluster (gets the full top corner + the day gap). */
  first: boolean;
  /** Last bubble of a cluster (gets the full bottom corner + the avatar). */
  last: boolean;
  /** A date changed before this message. */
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

    const joinsPrev =
      !!prev &&
      !dayChanged &&
      prev.senderId === message.senderId &&
      isMine(prev) === mine &&
      minutesBetween(prev, message) <= BURST_GAP_MINUTES;

    const joinsNext =
      !!next &&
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
}: {
  messages: MessageRow[];
  currentUserId?: string;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactions: ReactionMap;
  onToggleReaction: (messageId: string, emoji: string) => void;
}) {
  const rows = buildRows(messages, currentUserId);
  const [openFor, setOpenFor] = useState<string | null>(null);

  return (
    <div className="thread">
      {rows.map((row) => (
        <React.Fragment key={row.message.id}>
          {row.dayChanged && <DayPill iso={row.message.createdAt} />}
          <MessageRowView
            row={row}
            showAvatars={showAvatars}
            avatarLabel={avatarLabel}
            avatarSrc={avatarSrc}
            reactions={reactions[row.message.id] ?? EMPTY}
            barOpen={openFor === row.message.id}
            onOpenBar={() => setOpenFor(row.message.id)}
            onCloseBar={() => setOpenFor((cur) => (cur === row.message.id ? null : cur))}
            onToggleReaction={(emoji) => onToggleReaction(row.message.id, emoji)}
          />
        </React.Fragment>
      ))}
    </div>
  );
}

const EMPTY: MessageReaction[] = [];

function MessageRowView({
  row,
  showAvatars,
  avatarLabel,
  avatarSrc,
  reactions,
  barOpen,
  onOpenBar,
  onCloseBar,
  onToggleReaction,
}: {
  row: RowMeta;
  showAvatars: boolean;
  avatarLabel?: string;
  avatarSrc?: string | null;
  reactions: MessageReaction[];
  barOpen: boolean;
  onOpenBar: () => void;
  onCloseBar: () => void;
  onToggleReaction: (emoji: string) => void;
}) {
  const { message, mine, first, last } = row;
  const bubbleRef = useRef<HTMLDivElement>(null);
  const longPress = useLongPress(onOpenBar);

  const showAvatar = showAvatars && !mine && last;

  return (
    <div
      className={`msg-row ${mine ? "is-mine" : "is-theirs"} ${first ? "starts-cluster" : ""} ${
        barOpen ? "is-active" : ""
      }`}
    >
      {/* Avatar gutter: always reserved so bubbles in a cluster stay aligned. */}
      {!mine && (
        <div className="msg-avatar">
          {showAvatar && <Avatar label={avatarLabel ?? "?"} src={avatarSrc} size={28} />}
        </div>
      )}

      {/* The column is what carries max-width, so reaction chips wrap under the
          bubble instead of stretching the row. */}
      <div className="msg-col">
        <div className="msg-bubble-line">
          <div
            ref={bubbleRef}
            role="button"
            tabIndex={0}
            aria-haspopup="dialog"
            aria-expanded={barOpen}
            onDoubleClick={() => onToggleReaction(DOUBLE_TAP_REACTION)}
            onContextMenu={(e) => {
              e.preventDefault();
              onOpenBar();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenBar();
              }
            }}
            {...longPress}
            className={`bubble ${mine ? "bubble-out" : "bubble-in"} ${first ? "is-first" : ""} ${
              last ? "is-last" : ""
            }`}
          >
            <p className="bubble-text">
              {message.content}
              {/* Invisible spacer reserving room for the timestamp on the last
                  line — the classic messenger trick that stops the meta from
                  overlapping the final word, without floats. */}
              <span className="bubble-time-spacer" aria-hidden>
                {formatTime(message.createdAt)}
                {message.editedAt ? " edited" : ""}
                {mine ? "  " : ""}
              </span>
            </p>

            <span className="bubble-meta">
              {message.editedAt && <span className="bubble-edited">edited</span>}
              <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
              {mine && <CheckIcon />}
            </span>
          </div>

          {/* Desktop affordance: appears on hover, on the outside of the bubble. */}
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
    </div>
  );
}

/**
 * Long-press to open the reaction bar on touch devices.
 *
 * Cancels on move (so scrolling the thread never triggers it) and suppresses
 * the click that would otherwise follow the press.
 */
function useLongPress(onLongPress: () => void, delay = 420) {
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
      // Mouse users get the hover button and right-click; this is for touch/pen.
      if (e.pointerType === "mouse") return;
      fired.current = false;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        // A short haptic tick where the platform supports it.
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
    <svg
      className="bubble-check"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M18 7 9.2 16 5 11.8" />
      <path d="M22 7l-8.8 9" opacity="0.75" />
    </svg>
  );
}

function SmileIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
      <path d="M9 9.5h.01M15 9.5h.01" strokeWidth="2.6" />
    </svg>
  );
}
