"use client";

/**
 * The Activity panel (DESIGN_BACKLOG 5.3): the notification centre —
 * mentions, replies, reactions and joins in one list, with read state and
 * deep links into the conversation that produced each item.
 *
 * The feed comes from GET /api/notifications, derived at read time
 * (lib/activity-feed.ts). Opening an item marks it read (POST); "mark all"
 * clears the batch. The unread badge on the menu row is the same endpoint
 * polled lightly (useActivityUnread) — one source, one shape.
 */
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { Avatar } from "@/components/ui/Avatar";
import { useFormat, useT } from "@/lib/i18n";
import type { ActivityItem } from "@/lib/activity-feed";

type Feed = { items: ActivityItem[]; unread: number };

async function loadFeed(): Promise<Feed> {
  const res = await fetch("/api/notifications?limit=40", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not load activity");
  return (await res.json()) as Feed;
}

async function markRead(ids: string[]): Promise<void> {
  await fetch("/api/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

/** Unread count for badges. Polls gently; the panel itself is the sharp edge. */
export function useActivityUnread(): number {
  const { data } = useQuery({
    queryKey: ["activity-feed"],
    queryFn: loadFeed,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  return data?.unread ?? 0;
}

function kindLabel(kind: ActivityItem["kind"], t: (k: string) => string): string {
  switch (kind) {
    case "mention":
      return t("mentioned you");
    case "reply":
      return t("replied to your message");
    case "reaction":
      return t("reacted to your message");
    case "join":
      return t("joined the chat");
  }
}

function ActivityRow({
  item,
  onOpen,
}: {
  item: ActivityItem;
  onOpen: (item: ActivityItem) => void;
}) {
  const t = useT();
  const fmt = useFormat();
  return (
    <button
      type="button"
      data-testid="activity-item"
      data-kind={item.kind}
      onClick={() => onOpen(item)}
      className={`flex min-h-12 w-full items-start gap-3 border-b border-line px-4 py-3 text-start hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
        item.read ? "" : "bg-accent/[0.04]"
      }`}
    >
      <Avatar src={item.actorImage} label={item.actorName ?? item.actorUsername ?? "?"} size={36} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-semibold text-ink">{item.actorName ?? item.actorUsername}</span>
          <span className="shrink-0 text-xs text-fog">{kindLabel(item.kind, t)}</span>
          {!item.read ? <span aria-label={t("New")} className="h-2 w-2 shrink-0 rounded-full bg-accent" /> : null}
        </span>
        {item.emoji ? <span className="me-1 text-base leading-none">{item.emoji}</span> : null}
        {item.preview ? <span className="mt-0.5 block truncate text-xs text-fog">{item.preview}</span> : null}
        <span className="mt-0.5 block text-[11px] text-mist">
          {item.chatName ?? t("Chat")} · {fmt.time(new Date(item.createdAt))}
        </span>
      </span>
    </button>
  );
}

export function ActivityPanel({
  open,
  onClose,
  onOpenMessage,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  /** Jump to the message that produced the item (deep link). */
  onOpenMessage: (chatId: string, messageId: string) => void;
  /** For joins: open the chat they joined. */
  onOpenChat: (chatId: string) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [showError, setShowError] = useState(false);
  const { data, isLoading, refetch, isError } = useQuery({
    queryKey: ["activity-feed"],
    queryFn: loadFeed,
    enabled: open,
    refetchInterval: open ? 30_000 : false,
    staleTime: 10_000,
  });

  const applyRead = useCallback(
    (ids: string[]) => {
      queryClient.setQueryData<Feed>(["activity-feed"], (prev) =>
        prev
          ? {
              items: prev.items.map((i) => (ids.includes(i.id) ? { ...i, read: true } : i)),
              unread: prev.items.filter((i) => !ids.includes(i.id) && !i.read).length,
            }
          : prev,
      );
    },
    [queryClient],
  );

  const openItem = useCallback(
    (item: ActivityItem) => {
      applyRead([item.id]);
      void markRead([item.id]).catch(() => undefined);
      onClose();
      if (item.messageId) onOpenMessage(item.chatId, item.messageId);
      else onOpenChat(item.chatId);
    },
    [applyRead, onOpenChat, onOpenMessage, onClose],
  );

  const markAll = useCallback(() => {
    const ids = (data?.items ?? []).filter((i) => !i.read).map((i) => i.id);
    applyRead(ids);
    void markRead(ids).catch(() => undefined);
  }, [applyRead, data]);

  return (
    <Modal open={open} onClose={onClose} size="sm" label={t("Activity")}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <span className="text-sm font-semibold text-ink">{t("Activity")}</span>
        <button
          type="button"
          onClick={markAll}
          className="min-h-11 shrink-0 px-2 text-xs font-semibold text-accent hover:underline"
        >
          {t("Mark all as read")}
        </button>
      </div>
      {isError ? (
        <div role="alert" className="px-4 py-8 text-center text-[13px] text-danger">
          <p>{t("Could not load activity.")}</p>
          <button
            type="button"
            className="min-h-11 font-semibold underline"
            onClick={() => {
              setShowError(true);
              void refetch();
            }}
          >
            {t("Try again")}
          </button>
          {showError ? <p className="mt-2 text-xs text-mist">{t("Retrying…")}</p> : null}
        </div>
      ) : isLoading ? (
        <div className="px-4 py-8 text-center text-[13px] text-mist">{t("Loading…")}</div>
      ) : (data?.items.length ?? 0) === 0 ? (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-semibold text-ink">{t("No activity yet")}</p>
          <p className="mx-auto mt-1 max-w-xs text-xs text-fog">
            {t("New activity will appear here: mentions, replies, reactions and new members.")}
          </p>
        </div>
      ) : (
        <div className="max-h-[65vh] overflow-y-auto">
          {(data?.items ?? []).map((item) => (
            <ActivityRow key={item.id} item={item} onOpen={openItem} />
          ))}
        </div>
      )}
    </Modal>
  );
}
