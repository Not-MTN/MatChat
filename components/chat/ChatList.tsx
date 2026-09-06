"use client";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, lastMessagePreview, presenceLabel, unreadBadge } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { usePrefs } from "@/components/providers";
import { useLeaveChatList, useUpdateChatFlags } from "@/lib/chat-queries";
import { useChatActivityMap, activityLabel, type ActivityPerson } from "@/lib/use-typing";
import { Popover, type RectLike } from "@/components/chat/Popover";
import type { SwipeAction } from "@/lib/app-prefs";

/**
 * Distance a row must travel horizontally before the configured swipe action
 * fires, and the point past which the drag is treated as horizontal at all.
 */
const SWIPE_COMMIT_PX = 72;
const SWIPE_DIRECTION_PX = 10;
const SWIPE_MAX_PX = 96;

/** The label shown behind a row while it is being swiped. */
function swipeLabel(action: SwipeAction, chat: ChatSummary): string {
  switch (action) {
    case "pin":
      return chat.isPinned ? "Unpin" : "Pin";
    case "mute":
      return chat.isMuted ? "Unmute" : "Mute";
    case "delete":
      return "Delete";
    case "folder":
      return "Folder";
    case "archive":
    default:
      return chat.isArchived ? "Unarchive" : "Archive";
  }
}

export function ChatList({
  chats,
  activeId,
  onSelect,
  onOpen,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
}) {
  const { prefs } = usePrefs();
  const activities = useChatActivityMap();
  // Both reuse the existing PATCH/DELETE /api/chats/:id endpoints and the
  // shared optimistic-update logic — no second archive/mute system.
  const updateFlags = useUpdateChatFlags();
  const leaveChat = useLeaveChatList();
  const [menu, setMenu] = useState<{ chat: ChatSummary; anchor: RectLike } | null>(null);

  const patchChat = useCallback(
    (chat: ChatSummary, patch: Parameters<typeof updateFlags.mutate>[0]["patch"], done: string) => {
      updateFlags.mutate(
        { chatId: chat.id, patch },
        {
          onSuccess: () => toast.success(done),
          onError: (err) => toast.error((err as Error)?.message ?? "Couldn't update this chat"),
        }
      );
    },
    [updateFlags]
  );

  /** Shared by the swipe gesture and the context menu, so both behave identically. */
  const runAction = useCallback(
    (chat: ChatSummary, action: SwipeAction) => {
      if (action === "pin") {
        patchChat(chat, { pinned: !chat.isPinned }, chat.isPinned ? "Unpinned" : "Pinned");
      } else if (action === "mute") {
        // Muting only silences notifications: unread state is deliberately
        // left untouched here and on the server.
        patchChat(chat, { muted: !chat.isMuted }, chat.isMuted ? "Unmuted" : "Muted");
      } else if (action === "delete") {
        if (!confirm("Remove this chat from your list?")) return;
        leaveChat.mutate(chat.id, {
          onSuccess: () => toast.success("Chat removed"),
          onError: (err) => toast.error((err as Error)?.message ?? "Couldn't remove this chat"),
        });
      } else if (action === "archive") {
        patchChat(
          chat,
          { archived: !chat.isArchived },
          chat.isArchived ? "Unarchived" : "Archived"
        );
      } else {
        const current = chat.folder ?? "";
        const next = window.prompt("Folder name (empty to clear)", current);
        if (next == null) return;
        const folder = next.trim() ? next.trim().slice(0, 40) : null;
        patchChat(chat, { folder }, folder ? `Moved to ${folder}` : "Removed from folder");
      }
    },
    [patchChat, leaveChat]
  );

  if (chats.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <p className="mt-1 text-sm font-medium text-ink">No conversations yet</p>
        <p className="text-sm text-fog">Tap the pencil above to message someone.</p>
      </div>
    );
  }

  return (
    <div className="pb-2">
      {chats.map((c) => (
        <ChatRow
          key={c.id}
          chat={c}
          active={activeId === c.id}
          activity={activities.get(c.id)}
          three={prefs.chatListView === "three"}
          swipeAction={prefs.swipeAction}
          onSelect={onSelect}
          onOpen={onOpen}
          onAction={runAction}
          onMenu={(chat, anchor) => setMenu({ chat, anchor })}
        />
      ))}

      {/*
        Desktop (and long-press on touch) entry point for the same actions the
        swipe performs — the gesture model is not forced onto a mouse.
      */}
      <Popover
        open={!!menu}
        anchor={menu?.anchor ?? null}
        onClose={() => setMenu(null)}
        alignX="start"
        width={200}
        className="overflow-hidden rounded-2xl border border-line bg-panel-2 py-1 shadow-xl"
      >
        {menu ? (
          <ul>
            {(
              [
                ["archive", menu.chat.isArchived ? "Unarchive" : "Archive"],
                ["mute", menu.chat.isMuted ? "Unmute" : "Mute"],
                ["pin", menu.chat.isPinned ? "Unpin" : "Pin"],
                ["delete", "Delete"],
              ] as [SwipeAction, string][]
            ).map(([action, label]) => (
              <li key={action}>
                <button
                  onClick={() => {
                    const chat = menu.chat;
                    setMenu(null);
                    runAction(chat, action);
                  }}
                  className={`w-full px-4 py-2 text-left text-[14px] transition-colors hover:bg-white/[0.06] ${
                    action === "delete" ? "text-danger" : "text-ink"
                  }`}
                >
                  {label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </Popover>
    </div>
  );
}

/**
 * One conversation row.
 *
 * Memoised: the list re-renders on every poll/realtime tick, and without this
 * every row re-rendered even when only one chat changed.
 */
const ChatRow = React.memo(function ChatRow({
  chat: c,
  active,
  activity: activityPeople,
  three,
  swipeAction,
  onSelect,
  onOpen,
  onAction,
  onMenu,
}: {
  chat: ChatSummary;
  active: boolean;
  activity: ActivityPerson[] | undefined;
  three: boolean;
  swipeAction: SwipeAction;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  onAction: (chat: ChatSummary, action: SwipeAction) => void;
  onMenu: (chat: ChatSummary, anchor: RectLike) => void;
}) {
  const title = chatTitle(c);
  const presence = c.peer ? presenceLabel(c.peer) : { text: "", online: false };
  const preview = lastMessagePreview(c.lastMessage, c.type);
  const fallback = c.peer
    ? presence.online
      ? "online"
      : presence.text
        ? presence.text
        : `@${c.peer.username}`
    : c.type === "group"
      ? groupSubtitle(c.memberCount)
      : c.type === "channel"
        ? channelSubtitle(c.memberCount)
        : "";
  const activity = activityPeople?.length ? activityLabel(activityPeople, c.type) : null;
  const subtitle = activity ?? preview ?? fallback;
  const unread = c.unreadCount > 0;
  const badge = unreadBadge(c.unreadCount);
  const label = useMemo(() => swipeLabel(swipeAction, c), [swipeAction, c]);

  return (
    <SwipeRow
      onSwipe={() => onAction(c, swipeAction)}
      onLongPress={(anchor) => onMenu(c, anchor)}
      label={label}
      destructive={swipeAction === "delete"}
    >
      <button
        onClick={() => onSelect(c.id)}
        onDoubleClick={() => onOpen(c)}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(c, e.currentTarget.getBoundingClientRect());
        }}
        className={`group mx-1 flex w-[calc(100%-8px)] items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors ${
          active
            ? "bg-accent/[0.13] shadow-[inset_0_0_0_1px_rgba(47,155,255,0.22)]"
            : "hover:bg-white/[0.04] active:bg-white/[0.06]"
        }`}
        aria-pressed={active}
      >
        <span className="relative shrink-0 pl-1">
          <Avatar label={title} src={c.peer?.image} size={52} online={c.peer?.isOnline} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {/* Mute is shown next to the title; the unread badge is untouched. */}
            {c.isMuted ? <MutedGlyph /> : null}
            <span className={`truncate text-[15px] font-medium ${active ? "text-ink" : "text-ink/90"}`}>
              {title}
            </span>
            {c.folder ? (
              <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-accent">
                {c.folder}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-[13px]">
            <span
              className={`truncate ${
                activity
                  ? "font-medium text-accent"
                  : unread
                    ? "font-medium text-ink/80"
                    : "text-mist"
              }`}
            >
              {subtitle || (c.peer?.bio ? c.peer.bio : "\u00a0")}
            </span>
          </span>
          {three && c.peer?.bio ? (
            <span className="mt-0.5 block truncate text-[12px] text-fog">{c.peer.bio}</span>
          ) : null}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1 pr-1">
          <span className={`text-[11px] font-medium ${unread ? "text-accent" : "text-fog"}`}>
            {formatWhen(c.lastMessageAt ?? c.createdAt)}
          </span>
          {/*
            A muted chat still counts its unread messages — muting silences
            notifications, it does not mean "pretend nothing happened" — but
            the badge is rendered quietly so it does not demand attention.
          */}
          {unread ? (
            <span
              aria-label={`${c.unreadCount} unread ${c.unreadCount === 1 ? "message" : "messages"}`}
              className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                c.isMuted ? "bg-white/[0.14] text-mist" : "bg-accent text-white"
              }`}
            >
              {badge}
            </span>
          ) : (
            <span className="h-5" aria-hidden="true" />
          )}
        </span>
      </button>
    </SwipeRow>
  );
});

/**
 * Horizontal swipe wrapper.
 *
 * The gesture only claims the touch once the finger has clearly moved sideways
 * (SWIPE_DIRECTION_PX with |dx| > |dy|); until then the browser keeps the touch
 * for vertical scrolling, so the list never feels sticky and a scroll can never
 * archive a chat by accident. The row follows the finger and springs back on
 * release, and the action fires once, on release, past SWIPE_COMMIT_PX.
 */
function SwipeRow({
  children,
  onSwipe,
  onLongPress,
  label,
  destructive,
}: {
  children: React.ReactNode;
  onSwipe: () => void;
  onLongPress: (anchor: RectLike) => void;
  label: string;
  destructive?: boolean;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const axis = useRef<"none" | "x" | "y">("none");
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [dx, setDx] = useState(0);
  const [sliding, setSliding] = useState(false);

  const cancelLongPress = () => {
    if (longPress.current) {
      clearTimeout(longPress.current);
      longPress.current = null;
    }
  };

  const reset = () => {
    start.current = null;
    axis.current = "none";
    cancelLongPress();
    setSliding(true);
    setDx(0);
  };

  return (
    <div ref={host} className="relative overflow-hidden" title={`Swipe left to ${label.toLowerCase()}`}>
      {/* Action affordance behind the row; only painted while swiping. */}
      {dx < 0 ? (
        <div
          className={`pointer-events-none absolute inset-y-0 right-0 flex items-center justify-end pr-4 text-[12px] font-semibold uppercase tracking-wide ${
            destructive ? "text-danger" : "text-accent"
          }`}
          aria-hidden="true"
        >
          {label}
        </div>
      ) : null}

      <div
        style={{
          transform: dx ? `translate3d(${dx}px,0,0)` : undefined,
          transition: sliding ? "transform 180ms cubic-bezier(0.22,1,0.36,1)" : "none",
        }}
        onTransitionEnd={() => setSliding(false)}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY };
          axis.current = "none";
          setSliding(false);
          cancelLongPress();
          longPress.current = setTimeout(() => {
            if (axis.current !== "none") return;
            const rect = host.current?.getBoundingClientRect();
            if (rect) onLongPress(rect);
            start.current = null;
          }, 500);
        }}
        onTouchMove={(e) => {
          const s = start.current;
          if (!s) return;
          const t = e.touches[0];
          const mx = t.clientX - s.x;
          const my = t.clientY - s.y;
          if (axis.current === "none") {
            if (Math.abs(mx) < SWIPE_DIRECTION_PX && Math.abs(my) < SWIPE_DIRECTION_PX) return;
            // A vertical intent hands the touch back to the scroller for good.
            axis.current = Math.abs(mx) > Math.abs(my) ? "x" : "y";
            cancelLongPress();
            if (axis.current === "y") return;
          }
          if (axis.current !== "x") return;
          cancelLongPress();
          // Only left swipes act; a right drag is damped to nothing.
          setDx(mx < 0 ? Math.max(mx, -SWIPE_MAX_PX) : 0);
        }}
        onTouchEnd={() => {
          const committed = axis.current === "x" && dx <= -SWIPE_COMMIT_PX;
          reset();
          if (committed) onSwipe();
        }}
        onTouchCancel={reset}
      >
        {children}
      </div>
    </div>
  );
}

function MutedGlyph() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 text-fog"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Muted"
      role="img"
    >
      <path d="M3 3l18 18" />
      <path d="M18 8a6 6 0 0 0-9.3-5" />
      <path d="M6 8v5l-2 3h12" />
      <path d="M10.5 20a2 2 0 0 0 3 0" />
    </svg>
  );
}

function groupSubtitle(count: number | null): string {
  if (count == null || count <= 0) return "Group";
  return `${count} ${count === 1 ? "member" : "members"}`;
}

function channelSubtitle(count: number | null): string {
  if (count == null || count <= 0) return "Channel";
  return `${count} ${count === 1 ? "subscriber" : "subscribers"}`;
}
