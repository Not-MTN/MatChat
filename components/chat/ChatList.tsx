"use client";
import { useFormat, useT as usePersianText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useCallback, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import type { ChatSummary } from "@/lib/chat-format";
import { captureHeroFrom, type HeroFrom } from "@/components/motion/hero";
import {
  chatTitle,
  formatWhen,
  isChatQuiet,
  lastMessagePreview,
  presenceLabel,
  snoozeUntil,
  unreadBadge,
} from "@/lib/chat-format";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { EmojiStatusBadge } from "@/components/chat/CustomEmoji";
import {
  computeDisplayNameStyle,
  computeNameplateStyle,
} from "@/lib/discord-profile";
import { usePrefs } from "@/components/providers";
import {
  useLeaveChatList,
  useReorderPinnedChats,
  useRestoreChatToList,
  useUpdateChatFlags,
} from "@/lib/chat-queries";
import { useChatActivityMap, activityLabel, type ActivityPerson } from "@/lib/use-typing";
import { Popover, type RectLike } from "@/components/chat/Popover";
import { EmptyState } from "@/components/ui/EmptyState";
import type { SwipeAction } from "@/lib/app-prefs";
import {
  ROW_HEIGHT_THREE_LINE,
  ROW_HEIGHT_TWO_LINE,
  useListWindow,
  useNowMinute,
} from "@/components/chat/use-list-window";

/**
 * Distance a row must travel horizontally before the configured swipe action
 * fires, and the point past which the drag is treated as horizontal at all.
 */
const SWIPE_COMMIT_PX = 72;
const SWIPE_DIRECTION_PX = 10;
const SWIPE_MAX_PX = 96;

/** Everything the long-press menu can do: the swipe actions plus snoozes. */
type RowAction = SwipeAction | "snooze-1h" | "snooze-tomorrow";

/** The label shown behind a row while it is being swiped. */
function swipeLabel(action: SwipeAction, chat: ChatSummary, now: number): string {
  switch (action) {
    case "pin":
      return chat.isPinned ? "Unpin" : "Pin";
    case "mute":
      // A snoozed chat is muted, so the gesture that reverses it is still
      // "Unmute" — the row must not claim to mute something already quiet.
      return isChatQuiet(chat, now) ? "Unmute" : "Mute";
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
  onSelect: (id: string, heroFrom?: HeroFrom | null) => void;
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
  /**
   * Snooze labels are the one thing on this screen that goes stale without any
   * data changing, so the list subscribes to a minute tick rather than reading
   * `Date.now()` during render (which React may repeat or skip at will).
   */
  // 0 during server render (nothing time-dependent may render there); the real
  // clock from the first client commit onward.
  const now = useNowMinute();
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
  const restoreChat = useRestoreChatToList();
  const t = usePersianText();
  const [menu, setMenu] = useState<{ chat: ChatSummary; anchor: RectLike } | null>(null);
  const [pendingAction, setPendingAction] = useState<{ chat: ChatSummary; kind: "folder" } | null>(null);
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
          onSuccess: () => toastOk(done),
          onError: (err) => toastBad((err as Error)?.message ?? "Couldn't update this chat"),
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
        /*
         * 7.9 — remove first, ask never. A confirmation modal over a row you
         * have already decided about is a second decision with the same answer;
         * an Undo toast is the same safety net with none of the interruption,
         * and it only appears after the thing it is undoing actually happened.
         */
        leaveChat.mutate(chat.id, {
          onSuccess: () => {
            toastInfo(`Removed ${chatTitle(chat)}`, {
              description: "It's out of your list — nothing was deleted.",
              action: { label: "Undo", onClick: () => restoreChat.mutate(chat.id) },
            });
          },
          onError: (err) => toastBad((err as Error)?.message ?? "Couldn't remove this chat"),
        });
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
    [patchChat, leaveChat, restoreChat]
  );

  /**
   * The menu's actions are the swipe actions plus the two snooze presets.
   * Keeping one dispatcher means the menu and the swipe gesture cannot drift
   * into two different ideas of what "mute" does.
   */
  const runRowAction = useCallback(
    (chat: ChatSummary, action: RowAction) => {
      if (action === "snooze-1h" || action === "snooze-tomorrow") {
        const until = snoozeUntil(action === "snooze-1h" ? "1h" : "tomorrow");
        patchChat(
          chat,
          { snoozedUntil: until.toISOString() },
          action === "snooze-1h" ? "Snoozed for 1 hour" : "Snoozed until tomorrow"
        );
        return;
      }
      runAction(chat, action);
    },
    [patchChat, runAction]
  );

  const commitPinnedOrder = useCallback(
    (orderedIds: string[]) => {
      reorderPinnedChats.mutate(orderedIds, {
        onError: (err) => toastBad((err as Error)?.message ?? "Couldn't reorder chats"),
      });
    },
    [reorderPinnedChats]
  );

  if (chats.length === 0) {
    // 4.22 — the same empty state every screen uses, with the chat drawing.
    return (
      <EmptyState
        art="chats"
        title={t("No conversations yet")}
        body={t("Tap the pencil above to message someone.")}
      />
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
              [
                "mute",
                isChatQuiet(menu.chat, now)
                  ? menu.chat.mutedUntil
                    ? "Unmute now (snoozed)"
                    : "Unmute"
                  : "Mute",
              ],
              // 7.11 — the two presets. They live above Pin because they are
              // the "deal with this later" pair, and a long-press menu is read
              // top-down: archive, quieten, pin, delete.
              ["snooze-1h", "Snooze for 1 hour"],
              ["snooze-tomorrow", "Snooze until tomorrow"],
              ["pin", menu.chat.isPinned ? "Unpin" : "Pin"],
              ["delete", "Delete"],
            ] as [RowAction, string][]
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
                  runRowAction(chat, action);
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
                  toastInfo("Export started — check your downloads");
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
      {pendingAction?.kind === "folder" ? (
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
          now={now}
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
        onCommitOrder={commitPinnedOrder}
        // The row is passed IN rather than imported by the reorder module, so
        // the motion runtime's chunk does not have to carry the whole sidebar
        // and the two modules never import each other.
        renderRow={(c, grip) => (
          <ChatRow
            chat={c}
            active={c.id === activeId}
            activity={activities.get(c.id)}
            three={three}
            swipeAction={prefs.swipeAction}
            onSelect={onSelect}
            onOpen={onOpen}
            onAction={runAction}
            onMenu={openMenu}
            now={now}
            gripLabel={grip.label}
            onGripPointerDown={grip.onPointerDown}
          />
        )}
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
 * 6.7 — the reorder runtime is code-split.
 *
 * `framer-motion` is the only third-party animation dependency in the tree and
 * it is used for exactly one thing: dragging a pinned row. Importing it at the
 * top of this file put the whole motion runtime in the sidebar's chunk, so the
 * first paint of a chat list downloaded a drag library. The group now lives in
 * its own module and is loaded on demand — the sidebar renders plain rows until
 * reorder mode opens, which is the only moment a drag can start.
 */
const PinnedReorderGroup = dynamic(
  () => import("./PinnedReorderGroup").then((m) => m.PinnedReorderGroup),
  { ssr: false }
);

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
  now,
  gripLabel,
  onGripPointerDown,
}: {
  chat: ChatSummary;
  /** The shared minute tick, so a snooze that ends while you watch updates. */
  now: number;
  active: boolean;
  activity: ActivityPerson[] | undefined;
  three: boolean;
  swipeAction: SwipeAction;
  onSelect: (id: string, heroFrom?: HeroFrom | null) => void;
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
  const label = useMemo(() => swipeLabel(swipeAction, c, now), [swipeAction, c, now]);

  return (
    <SwipeRow
      onSwipe={() => onAction(c, swipeAction)}
      onLongPress={(anchor, opener) => onMenu(c, anchor, opener)}
      label={label}
      destructive={swipeAction === "delete"}
    >
      <div className="relative mx-1 flex items-stretch overflow-hidden rounded-xl">
        <button
          onClick={(e) => onSelect(c.id, captureHeroFrom(e.currentTarget.querySelector("[data-hero-avatar]")))}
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
          className={`group flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2 text-start transition-colors ${three ? "h-[84px]" : "h-[68px]"} ${
            active ? "chat-row-active" : "hover:bg-hover active:bg-hover-2 hover:shadow-sm"
          }`}
          aria-pressed={active}
        >
        <span data-hero-avatar className="relative shrink-0 ps-1">
          <Avatar
            label={title}
            src={c.peer?.image}
            size={three ? 52 : 48}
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
            {/* A snoozed chat gets the same glyph with the hour it wakes up as
                its label: the difference between "quiet forever" and "quiet
                until 9" is exactly what the user needs to see at a glance. */}
            {isChatQuiet(c, now) ? <MutedGlyph until={c.mutedUntil} /> : null}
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
                isChatQuiet(c, now) ? "muted bg-pressed text-mist" : "bg-accent text-white"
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

function MutedGlyph({ until }: { until?: string | null }) {
  const translateStaticLabel = usePersianText();
  const fmt = useFormat();
  // The label is the whole accessible difference between muted and snoozed;
  // the drawing stays identical so the row does not grow a second icon.
  const label = until
    ? translateStaticLabel("Snoozed until {when}").replace(
        "{when}",
        fmt.time(until)
      )
    : translateStaticLabel("Muted");
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 text-fog"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={label}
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
