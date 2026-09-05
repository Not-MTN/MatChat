"use client";
import React, { useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, formatWhen, presenceLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { usePrefs } from "@/components/providers";
import { useQueryClient } from "@tanstack/react-query";
import { chatKeys } from "@/lib/chat-queries";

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
  const [archived, setArchived] = useState<Set<string>>(new Set());

  const runSwipe = async (chat: ChatSummary) => {
    const action = prefs.swipeAction;
    if (action === "pin") {
      await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !chat.isPinned }),
      });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      toast.success(chat.isPinned ? "Unpinned" : "Pinned");
    } else if (action === "mute") {
      await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ muted: !chat.isMuted }),
      });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      toast.success(chat.isMuted ? "Unmuted" : "Muted");
    } else if (action === "delete") {
      if (!confirm("Remove this chat from your list?")) return;
      await fetch(`/api/chats/${chat.id}`, { method: "DELETE" });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      toast.success("Chat removed");
    } else if (action === "archive") {
      setArchived((prev) => new Set(prev).add(chat.id));
      toast.success("Archived");
    } else {
      toast("Change folder", { description: "Folders are coming soon — chat marked." });
    }
  };

  const visible = chats.filter((c) => !archived.has(c.id));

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
        const subtitle = c.peer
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
                </span>
                <span className="mt-0.5 flex items-center gap-1 text-[13px] text-mist">
                  <span className="truncate">{subtitle || (c.peer?.bio ? c.peer.bio : "\u00a0")}</span>
                </span>
                {three && c.peer?.bio ? (
                  <span className="mt-0.5 block truncate text-[12px] text-fog">{c.peer.bio}</span>
                ) : null}
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 pr-1">
                <span className={`text-[11px] font-medium ${presence.online ? "text-accent" : "text-fog"}`}>
                  {formatWhen(c.lastMessageAt ?? c.createdAt)}
                </span>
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
