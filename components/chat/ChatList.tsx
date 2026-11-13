"use client";
import { useT as usePersianText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Reorder, useDragControls, type DragControls } from "framer-motion";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, lastMessagePreview, presenceLabel, unreadBadge } from "@/lib/chat-format";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { EmojiStatusBadge } from "@/components/chat/CustomEmoji";
import {
  computeDisplayNameStyle,
  computeNameplateStyle,
} from "@/lib/discord-profile";
import { usePrefs } from "@/components/providers";
import { useLeaveChatList, useReorderPinnedChats, useUpdateChatFlags } from "@/lib/chat-queries";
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
  reorderPinned,
}: {
  chats: ChatSummary[];
  activeId?: string;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  /**
   * Render the pinned chats as their own reorderable group above the list
   * (drag-grip reorder). The sidebar enables this only when `chats` is the
   * complete inbox — never while searching or in archive/folders, where a
   * subset of the pinned set would make the reorder request fail validation.
   */
  reorderPinned?: boolean;
}) {
  const { prefs } = usePrefs();
  const activities = useChatActivityMap();
  // Simple mode folds the secondary layer of every row: no folder chips, and
  // the row's third line of meta is dropped. Nothing else about the list
  // changes — the same conversations, the same actions, less furniture.
  const simple = prefs.simpleMode;
  const three = prefs.chatListView === "three" && !simple;

  // Pinned chats always sort to the head of `chats` (compareChats / the server
  // ORDER BY), so the split is a stable partition.
  const pinnedChats = useMemo(() => chats.filter((c) => c.isPinned), [chats]);
  const reorderMode = !!reorderPinned && pinnedChats.length > 0;
  const listChats = useMemo(
    () => (reorderMode ? chats.filter((c) => !c.isPinned) : chats),
    [chats, reorderMode]
  );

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
    // Walk up from the windowed host. In reorder mode the host is nested under
    // the pinned group, so skipping intermediate plain divs still reaches the
    // sidebar's scroller.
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
    listChats.length,
    three ? ROW_HEIGHT_THREE_LINE : ROW_HEIGHT_TWO_LINE,
    hostRef,
    getScroller
  );
  const visibleChats = useMemo(() => listChats.slice(start, end), [listChats, start, end]);
  // Both reuse the existing PATCH/DELETE /api/chats/:id endpoints and the
  // shared optimistic-update logic — no second archive/mute system.
  const updateFlags = useUpdateChatFlags();
  const reorderPinnedChats = useReorderPinnedChats();
  const leaveChat = useLeaveChatList();
  const [menu, setMenu] = useState<{ chat: ChatSummary; anchor: RectLike } | null>(null);
  const [pendingAction, setPendingAction] = useState<{ chat: ChatSummary; kind: "delete" | "folder" } | null>(null);
  const [folderName, setFolderName] = useState("");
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
        setPendingAction({ chat, kind: "delete" });
      } else if (action === "archive") {
        patchChat(
          chat,
          { archived: !chat.isArchived },
          chat.isArchived ? "Unarchived" : "Archived"
        );
      } else {
        setFolderName(chat.folder ?? "");
        setPendingAction({ chat, kind: "folder" });
      }
    },
    [patchChat]
  );

  const commitPinnedOrder = useCallback(
    (orderedIds: string[]) => {
      reorderPinnedChats.mutate(orderedIds, {
        onError: (err) => toast.error((err as Error)?.message ?? "Couldn't reorder chats"),
      });
    },
    [reorderPinnedChats]
  );

  if (chats.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-elev text-mist">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-9 8.4 9 9 0 0 1-3.6-.7L3 21l1.8-5.1a8.5 8.5 0 0 1-.8-3.7 8.38 8.38 0 0 1 8.4-9 8.38 8.38 0 0 1 8.6 8.3Z" />
          </svg>
        </span>
        <p className="text-sm font-medium text-ink"><Trans text={"No conversations yet"} /></p>
        <p className="text-[13px] text-fog"><Trans text={"Tap the pencil above to message someone."} /></p>
      </div>
    );
  }

  // Shared by both layouts below: the actions menu is anchored to whatever row
  // opened it and rendered through a portal, so its DOM position relative to
  // the windowed list is irrelevant.
  const actionsMenu = (
    <Popover
      open={!!menu}
      anchor={menu?.anchor ?? null}
      onClose={closeMenu}
      alignX="start"
      width={200}
      className="shadow-pop overflow-hidden rounded-2xl border border-line bg-panel py-1"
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
                className={`w-full px-4 py-2 text-start text-[14px] transition-colors hover:bg-hover-2 focus:bg-hover-2 focus:outline-none ${
                  action === "delete" ? "text-danger" : "text-ink"
                }`}
              >
                {label}
              </button>
            </li>
          ))}
          {/*
            Export is not a swipe action — it is a download, and the only reason it
            lives in this menu rather than in settings is that the thing a person
            wants to save is the chat they are looking at. The link is a same-origin
            GET with Content-Disposition, so the browser's own download manager does
            the work: no blob buffering in the tab, and a 20,000-message chat does
            not have to fit in memory to be saved.
          */}
          <li role="none" className="mt-1 border-t border-line pt-1">
            {([
              ["json", "Export chat (JSON)"],
              ["txt", "Export chat (text)"],
            ] as const).map(([format, label]) => (
              <button
                key={format}
                role="menuitem"
                onClick={() => {
                  const chatId = menu.chat.id;
                  closeMenu();
                  const a = document.createElement("a");
                  a.href = `/api/export/${chatId}?format=${format}`;
                  a.download = "";
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  toast("Export started — check your downloads");
                }}
                className="w-full px-4 py-2 text-start text-[14px] text-ink transition-colors hover:bg-hover-2 focus:bg-hover-2 focus:outline-none"
              >
                {label}
              </button>
            ))}
          </li>
        </ul>
      ) : null}
    </Popover>
  );

  const actionDialog = (
    <Modal open={!!pendingAction} onClose={() => setPendingAction(null)} size="sm">
      {pendingAction?.kind === "delete" ? (
        <div className="space-y-4 p-5">
          <h2 className="text-lg font-semibold text-ink"><Trans text={"Remove chat?"} /></h2>
          <p className="text-sm text-fog"><Trans text={"Remove this chat from your list?"} /></p>
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-xl px-4 py-2 text-ink hover:bg-hover-2" onClick={() => setPendingAction(null)}><Trans text={"Cancel"} /></button>
            <button type="button" className="rounded-xl bg-danger px-4 py-2 text-white" onClick={() => {
              const id = pendingAction.chat.id;
              setPendingAction(null);
              leaveChat.mutate(id, {
                onSuccess: () => toast.success("Chat removed"),
                onError: (err) => toast.error((err as Error)?.message ?? "Couldn't remove this chat"),
              });
            }}><Trans text={"Remove"} /></button>
          </div>
        </div>
      ) : pendingAction?.kind === "folder" ? (
        <form className="space-y-4 p-5" onSubmit={(event) => {
          event.preventDefault();
          const folder = folderName.trim().slice(0, 40) || null;
          patchChat(pendingAction.chat, { folder }, folder ? `Moved to ${folder}` : "Removed from folder");
          setPendingAction(null);
        }}>
          <h2 className="text-lg font-semibold text-ink"><Trans text={"Move to folder"} /></h2>
          <label className="block text-sm text-fog" htmlFor="chat-folder-name"><Trans text={"Folder name (leave empty to clear)"} /></label>
          <input id="chat-folder-name" className="w-full rounded-xl border border-line bg-elev px-3 py-2 text-ink" maxLength={40} value={folderName} onChange={(event) => setFolderName(event.target.value)} />
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-xl px-4 py-2 text-ink hover:bg-hover-2" onClick={() => setPendingAction(null)}><Trans text={"Cancel"} /></button>
            <button type="submit" className="rounded-xl bg-accent px-4 py-2 text-white"><Trans text={"Save"} /></button>
          </div>
        </form>
      ) : null}
    </Modal>
  );

  const windowedRows = (
    <>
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
    </>
  );

  if (!reorderMode) {
    return (
      <div className="pb-2" ref={hostRef}>
        {windowedRows}
        {actionsMenu}
        {actionDialog}
      </div>
    );
  }

  // Pinned chats are always mounted above the windowed rows (never more than
  // MAX_PINNED_CHATS of them), so the window maths on hostRef below starts
  // exactly where the first unpinned row sits.
  return (
    <>
      <PinnedReorderGroup
        chats={pinnedChats}
        activeId={activeId}
        three={three}
        activities={activities}
        swipeAction={prefs.swipeAction}
        onSelect={onSelect}
        onOpen={onOpen}
        onAction={runAction}
        onMenu={openMenu}
        onCommitOrder={commitPinnedOrder}
      />
      <div className="pb-2" ref={hostRef}>
        {windowedRows}
        {actionsMenu}
        {actionDialog}
      </div>
    </>
  );
}

/**
 * The pinned section, reorderable by dragging its grip (touch or mouse).
 *
 * This is the ONLY place a chat's order can be rearranged, and it deliberately
 * sits above the ordinary list so the two never share a gesture: dragging a
 * pinned row reorders it, while every other interaction (tap to open, swipe
 * actions, the long-press menu, right-click) still lives on the row and is
 * untouched by the grip. Committing sends the whole pinned arrangement through
 * useReorderPinnedChats, whose optimistic cache write + per-field rollback keep
 * the sidebar in sync with the server.
 */
function PinnedReorderGroup({
  chats,
  activeId,
  three,
  activities,
  swipeAction,
  onSelect,
  onOpen,
  onAction,
  onMenu,
  onCommitOrder,
}: {
  chats: ChatSummary[];
  activeId?: string;
  three: boolean;
  activities: ReturnType<typeof useChatActivityMap>;
  swipeAction: SwipeAction;
  onSelect: (id: string) => void;
  onOpen: (chat: ChatSummary) => void;
  onAction: (chat: ChatSummary, action: SwipeAction) => void;
  onMenu: (chat: ChatSummary, anchor: RectLike, opener: HTMLElement | null) => void;
  onCommitOrder: (orderedIds: string[]) => void;
}) {
  // Local order during the drag; the authoritative order lives in the server
  // and arrives back through `chats`. Reset whenever the pinned set itself
  // changes (a pin/unpin elsewhere) — but never mid-drag.
  const [order, setOrder] = useState<string[]>(() => chats.map((c) => c.id));
  const dragging = useRef(false);
  useEffect(() => {
    if (dragging.current) return;
    setOrder((prev) => {
      const prevSet = new Set(prev);
      const nextSet = chats.map((c) => c.id);
      if (prev.length === nextSet.length && nextSet.every((id) => prevSet.has(id))) {
        return prev; // same members — keep the arrangement the user is making
      }
      return nextSet;
    });
  }, [chats]);

  const byId = useMemo(() => new Map(chats.map((c) => [c.id, c])), [chats]);

  const handleReorder = useCallback((next: string[]) => {
    setOrder(next);
  }, []);

  const handleDragEnd = useCallback(() => {
    dragging.current = false;
  }, []);

  const commit = useCallback(() => {
    onCommitOrder(order);
  }, [onCommitOrder, order]);

  return (
    <Reorder.Group
      axis="y"
      values={order}
      onReorder={handleReorder}
      className="m-0 list-none p-0"
    >
      {order.map((id, index) => {
        const c = byId.get(id);
        if (!c) return null;
        return (
          <PinnedChatItem
            key={id}
            chat={c}
            active={activeId === c.id}
            activity={activities.get(c.id)}
            three={three}
            swipeAction={swipeAction}
            onSelect={onSelect}
            onOpen={onOpen}
            onAction={onAction}
            onMenu={onMenu}
            onDragStart={() => {
              dragging.current = true;
            }}
            onDragEnd={() => {
              handleDragEnd();
              commit();
            }}
            last={index === order.length - 1}
          />
        );
      })}
    </Reorder.Group>
  );
}

function PinnedChatItem({
  chat,
  active,
  activity,
  three,
  swipeAction,
  onSelect,
  onOpen,
  onAction,
  onMenu,
  onDragStart,
  onDragEnd,
  last,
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
  onDragStart: () => void;
  onDragEnd: () => void;
  last: boolean;
}) {
  const controls: DragControls = useDragControls();
  return (
    <Reorder.Item
      value={chat.id}
      dragListener={false}
      dragControls={controls}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className="m-0 list-none p-0"
      style={{ marginBottom: last ? 4 : 0 }}
    >
      <ChatRow
        chat={chat}
        active={active}
        activity={activity}
        three={three}
        swipeAction={swipeAction}
        onSelect={onSelect}
        onOpen={onOpen}
        onAction={onAction}
        onMenu={onMenu}
        gripLabel={chatTitle(chat)}
        onGripPointerDown={(e) => {
          // Starting the drag from the grip only: the rest of the row keeps its
          // tap/swipe/long-press behaviour untouched. `snapToCursor` keeps the
          // row under the finger from the very first pixel.
          controls.start(e, { snapToCursor: true });
        }}
      />
    </Reorder.Item>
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
  gripLabel,
  onGripPointerDown,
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
  /** When set, the row renders a drag grip labelled with this chat title. */
  gripLabel?: string;
  onGripPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
}) {
  // Read the preference here rather than plumbing it through three wrappers:
  // simple mode is a display rule about this row, and ChatRow is where the row
  // is drawn.
  const { prefs: rowPrefs } = usePrefs();
  const simple = rowPrefs.simpleMode;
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
      <div className="relative mx-1 flex items-stretch overflow-hidden rounded-xl">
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
          style={
            !active && c.peer
              ? computeNameplateStyle(
                  c.peer.profileStyle?.nameplateStyle,
                  c.peer.themePrimary,
                  c.peer.themeAccent
                )
              : undefined
          }
          className={`group flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2.5 text-start transition-colors ${
            active ? "chat-row-active" : "hover:bg-hover active:bg-hover-2 hover:shadow-sm"
          }`}
          aria-pressed={active}
        >
        <span className="relative shrink-0 ps-1">
          <Avatar
            label={title}
            src={c.peer?.image}
            size={52}
            online={c.peer?.isOnline}
            presence={c.peer?.presence}
            decoration={c.peer?.avatarDecoration}
            shape={c.peer?.profileStyle?.avatarShape}
            animateDecoration={c.peer?.profileStyle?.animateDecoration !== false}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {/* Mute is shown next to the title; the unread badge is untouched. */}
            {c.isMuted ? <MutedGlyph /> : null}
            {c.type === "secret" ? <LockGlyph /> : null}
            <span
              style={c.peer ? computeDisplayNameStyle(c.peer.profileStyle) : undefined}
              className={`truncate text-[15px] font-medium ${active ? "text-ink" : "text-ink/90"}`}
            >
              {title}
            </span>
            {c.peer?.emojiStatus ? (
              <EmojiStatusBadge emojiStatus={c.peer.emojiStatus} size={14} />
            ) : null}
            {/* The tick rides on the person, not the conversation: only a direct
                chat has a peer to be ticked, and a group's title is its own. */}
            <OfficialMark id={c.peer?.id} size={13} />
            {c.folder && !simple ? (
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
        <span className="flex shrink-0 flex-col items-end gap-1 pe-1">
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
              className={`unread-badge inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                c.isMuted ? "muted bg-pressed text-mist" : "bg-accent text-white"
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
      {onGripPointerDown ? (
        <GripHandle label={gripLabel ?? ""} onPointerDown={onGripPointerDown} />
      ) : null}
      </div>
    </SwipeRow>
  );
});

/** Drag grip shown on pinned rows so they can be reordered. */
function GripHandle({
  label,
  onPointerDown,
}: {
  label: string;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Reorder ${label}`}
      title="Drag to reorder pinned chat"
      // touch-action: none keeps the browser from claiming this touch for
      // scrolling before the drag has a chance to start.
      style={{ touchAction: "none" }}
      onPointerDown={(e) => {
        // Stop the SwipeRow beneath from treating the press as the start of a
        // horizontal swipe, and prevent the row button's focus/click noise.
        e.preventDefault();
        e.stopPropagation();
        onPointerDown(e);
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="flex w-8 shrink-0 cursor-grab touch-none items-center justify-center self-stretch text-fog transition-colors hover:bg-hover active:cursor-grabbing active:bg-hover-2"
    >
      <GripDots />
    </button>
  );
}

function GripDots() {
  return (
    <svg width="10" height="18" viewBox="0 0 10 18" fill="currentColor" aria-hidden="true">
      <circle cx="3" cy="3" r="1.6" />
      <circle cx="7" cy="3" r="1.6" />
      <circle cx="3" cy="9" r="1.6" />
      <circle cx="7" cy="9" r="1.6" />
      <circle cx="3" cy="15" r="1.6" />
      <circle cx="7" cy="15" r="1.6" />
    </svg>
  );
}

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
          className={`pointer-events-none absolute inset-y-0 end-0 flex items-center justify-end pe-4 text-[12px] font-semibold uppercase tracking-wide ${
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
  const translateStaticLabel = usePersianText();
  return (
    <span className="flex h-5 items-center" aria-label={translateStaticLabel("Pinned")} role="img">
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
  const translateStaticLabel = usePersianText();
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 text-fog"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={translateStaticLabel("Muted")}
      role="img"
    >
      <path d="M3 3l18 18" />
      <path d="M18 8a6 6 0 0 0-9.3-5" />
      <path d="M6 8v5l-2 3h12" />
      <path d="M10.5 20a2 2 0 0 0 3 0" />
    </svg>
  );
}

/** Padlock shown beside a secret chat's title, in the same muted style as mute. */
function LockGlyph() {
  const translateStaticLabel = usePersianText();
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 text-fog"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={translateStaticLabel("Encrypted")}
      role="img"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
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
