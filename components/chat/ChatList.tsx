"use client";
import React, { useRef } from "react";
import { toast } from "sonner";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, lastMessagePreview, presenceLabel, unreadBadge } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { usePrefs } from "@/components/providers";
import { useQueryClient } from "@tanstack/react-query";
import { chatKeys } from "@/lib/chat-queries";
import { useChatActivityMap, activityLabel } from "@/lib/use-typing";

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
  const queryClient = useQueryClient();
  const activities = useChatActivityMap();

  const patchChat = async (id: string, body: Record<string, unknown>) => {
    await fetch(`/api/chats/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    queryClient.invalidateQueries({ queryKey: chatKeys.chats });
  };

  const runSwipe = async (chat: ChatSummary) => {
    const action = prefs.swipeAction;
    if (action === "pin") {
      await patchChat(chat.id, { pinned: !chat.isPinned });
      toast.success(chat.isPinned ? "Unpinned" : "Pinned");
    } else if (action === "mute") {
      await patchChat(chat.id, { muted: !chat.isMuted });
      toast.success(chat.isMuted ? "Unmuted" : "Muted");
    } else if (action === "delete") {
      if (!confirm("Remove this chat from your list?")) return;
      await fetch(`/api/chats/${chat.id}`, { method: "DELETE" });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      toast.success("Chat removed");
    } else if (action === "archive") {
      await patchChat(chat.id, { archived: !chat.isArchived });
      toast.success(chat.isArchived ? "Unarchived" : "Archived");
    } else {
      const current = chat.folder ?? "";
      const next = window.prompt("Folder name (empty to clear)", current);
      if (next == null) return;
      const folder = next.trim() ? next.trim().slice(0, 40) : null;
      await patchChat(chat.id, { folder });
      toast.success(folder ? `Moved to ${folder}` : "Removed from folder");
    }
  };

  const visible = chats;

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
      {visible.map((c) => {
        const title = chatTitle(c);
        const presence = c.peer ? presenceLabel(c.peer) : { text: "", online: false };
        // The subtitle is the conversation itself. It used to show presence
        // ("last seen 3h ago"), which is duplicated by the avatar dot and tells
        // you nothing about what was actually said. Presence only fills in when
        // there is no message yet.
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
        const activityPeople = activities.get(c.id);
        const activity = activityPeople?.length ? activityLabel(activityPeople, c.type) : null;
        const subtitle = activity ?? preview ?? fallback;
        const unread = c.unreadCount > 0;
        const badge = unreadBadge(c.unreadCount);
        const active = activeId === c.id;
        const three = prefs.chatListView === "three";

        return (
          <SwipeRow key={c.id} onSwipe={() => void runSwipe(c)} label={prefs.swipeAction}>
            <button
              onClick={() => onSelect(c.id)}
              onDoubleClick={() => onOpen(c)}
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
      })}
    </div>
  );
}

function SwipeRow({ children, onSwipe, label }: { children: React.ReactNode; onSwipe: () => void; label: string }) {
  const startX = useRef<number | null>(null);
  return (
    <div
      title={`Swipe left to ${label}`}
      onTouchStart={(e) => {
        startX.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        if (startX.current == null) return;
        const dx = e.changedTouches[0].clientX - startX.current;
        startX.current = null;
        if (dx < -72) onSwipe();
      }}
    >
      {children}
    </div>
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
