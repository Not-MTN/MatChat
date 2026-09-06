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
import {
  ROW_HEIGHT_THREE_LINE,
  ROW_HEIGHT_TWO_LINE,
  useListWindow,
} from "@/components/chat/use-list-window";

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
  const three = prefs.chatListView === "three";

  /**
   * Long lists are windowed: only the visible rows are mounted.
   *
   * The scroller is the sidebar's list container, i.e. this component's
   * scrollable ancestor, so the hook walks up to find it rather than
   * introducing a second scroll container (which would break the pull-down
   * archive reveal that reads the same scrollTop).
   */
  const hostRef = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(() => {
    let node: HTMLElement | null = hostRef.current?.parentElement ?? null;
    while (node) {
      const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
      const overflowY = style?.overflowY;
      if (overflowY === "auto" || overflowY === "scroll") return node;
      node = node.parentElement;
    }
    return null;
  }, []);
  const { start, end, padTop, padBottom } = useListWindow(
    chats.length,
    three ? ROW_HEIGHT_THREE_LINE : ROW_HEIGHT_TWO_LINE,
    hostRef,
    getScroller
  );
  const visibleChats = useMemo(() => chats.slice(start, end), [chats, start, end]);
  // Both reuse the existing PATCH/DELETE /api/chats/:id endpoints and the
  // shared optimistic-update logic — no second archive/mute system.
  const updateFlags = useUpdateChatFlags();
  const leaveChat = useLeaveChatList();
  const [menu, setMenu] = useState<{ chat: ChatSummary; anchor: RectLike } | null>(null);
  /** The row that opened the menu, so focus can be handed back on close. */
  const menuOpener = useRef<HTMLElement | null>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
    // Returning focus is what makes the menu usable without a mouse: otherwise
    // dismissing it drops the caret back to the top of the document.
    menuOpener.current?.focus();
    menuOpener.current = null;
  }, []);

  const openMenu = useCallback((chat: ChatSummary, anchor: RectLike, opener: HTMLElement | null) => {
    menuOpener.current = opener;
    setMenu({ chat, anchor });
  }, []);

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
    <div className="pb-2" ref={hostRef}>
      {/*
        Spacers stand in for the rows outside the window so the scrollbar keeps
        its full length and every scroll position matches the unwindowed list.
      */}
      {padTop > 0 && <div style={{ height: padTop }} aria-hidden="true" />}
      {visibleChats.map((c) => (
        <ChatRow
          key={c.id}
          chat={c}
          active={activeId === c.id}
          activity={activities.get(c.id)}
          three={three}
          swipeAction={prefs.swipeAction}
          onSelect={onSelect}
          onOpen={onOpen}
          onAction={runAction}
          onMenu={openMenu}
        />
      ))}
      {padBottom > 0 && <div style={{ height: padBottom }} aria-hidden="true" />}

      {/*
        Desktop (and long-press on touch) entry point for the same actions the
        swipe performs — the gesture model is not forced onto a mouse.
      */}
      <Popover
        open={!!menu}
        anchor={menu?.anchor ?? null}
        onClose={closeMenu}
        alignX="start"
        width={200}
        className="overflow-hidden rounded-2xl border border-line bg-panel-2 py-1 shadow-xl"
      >
        {menu ? (
          <ul
            role="menu"
            aria-label={`Actions for ${chatTitle(menu.chat)}`}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                closeMenu();
              }
            }}
          >
            {(
              [
                ["archive", menu.chat.isArchived ? "Unarchive" : "Archive"],
                ["mute", menu.chat.isMuted ? "Unmute" : "Mute"],
                ["pin", menu.chat.isPinned ? "Unpin" : "Pin"],
                ["delete", "Delete"],
              ] as [SwipeAction, string][]
            ).map(([action, label], i) => (
              <li key={action} role="none">
                <button
                  role="menuitem"
                  // Focus the first item on open so the menu is immediately
                  // operable from the keyboard.
                  autoFocus={i === 0}
                  onClick={() => {
                    const chat = menu.chat;
                    closeMenu();
                    runAction(chat, action);
                  }}
                  className={`w-full px-4 py-2 text-left text-[14px] transition-colors hover:bg-white/[0.06] focus:bg-white/[0.08] focus:outline-none ${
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
  onMenu: (chat: ChatSummary, anchor: RectLike, opener: HTMLElement | null) => void;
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
      onLongPress={(anchor, opener) => onMenu(c, anchor, opener)}
      label={label}
      destructive={swipeAction === "delete"}
    >
      <button
        onClick={() => onSelect(c.id)}
        onDoubleClick={() => onOpen(c)}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(c, e.currentTarget.getBoundingClientRect(), e.currentTarget);
        }}
        onKeyDown={(e) => {
          // Keyboard equivalent of right-click / long-press. Without this the
          // chat actions were reachable only by pointer.
          const menuKey =
            e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
          if (!menuKey) return;
          e.preventDefault();
          onMenu(c, e.currentTarget.getBoundingClientRect(), e.currentTarget);
        }}
        className={`group mx-1 flex w-[calc(100%-8px)] items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors ${
          active
            ? "bg-accent/[0.13] shadow-[inset_0_0_0_1px_rgba(16,185,129,0.22)]"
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
          ) : c.isPinned ? (
            /* Pinned rows sort to the top; without a marker that order reads as
               arbitrary. Shown only when no unread badge occupies the slot, so
               the layout height never changes. */
            <PinnedGlyph />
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
  onLongPress: (anchor: RectLike, opener: HTMLElement | null) => void;
  label: string;
  destructive?: boolean;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const axis = useRef<"none" | "x" | "y">("none");
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [dx, setDx] = useState(0);
  /**
   * Mirrors `dx` for the commit decision. Reading the state variable in
   * onTouchEnd is unreliable: on a fast flick the last touchmove and the
   * touchend can be processed in the same React batch, so `dx` would still be
   * the previous render's value and the swipe would silently do nothing.
   */
  const dxRef = useRef(0);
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
    dxRef.current = 0;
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
            if (rect) onLongPress(rect, host.current?.querySelector("button") ?? null);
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
          const next = mx < 0 ? Math.max(mx, -SWIPE_MAX_PX) : 0;
          dxRef.current = next;
          setDx(next);
        }}
        onTouchEnd={(e) => {
          // Prefer the actual final touch position over the last rendered value
          // so a fast flick that outruns React's batching still commits.
          const s = start.current;
          const finalX = e.changedTouches[0]?.clientX;
          const travelled =
            s && finalX !== undefined
              ? Math.max(finalX - s.x, -SWIPE_MAX_PX)
              : dxRef.current;
          const committed = axis.current === "x" && travelled <= -SWIPE_COMMIT_PX;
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

function PinnedGlyph() {
  return (
    <span className="flex h-5 items-center" aria-label="Pinned" role="img">
      <svg
        className="h-3.5 w-3.5 text-fog"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 17v5" />
        <path d="M9 10.76V5h6v5.76a2 2 0 0 0 .55 1.38L17 13.5V17H7v-3.5l1.45-1.36A2 2 0 0 0 9 10.76Z" />
      </svg>
    </span>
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
