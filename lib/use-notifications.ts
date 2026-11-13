"use client";
import { sounds } from "@/lib/sounds";
import { useEffect, useMemo, useRef } from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { chatTitle, isChatQuiet, lastMessagePreview } from "@/lib/chat-format";
import { showLocalNotification } from "@/lib/notifications";

/**
 * In-tab notification behaviour, driven by data the app already has.
 *
 * There is no second polling loop here: the chat list is kept current by the
 * Phase 2 SSE stream, so watching its unread counts is equivalent to watching
 * for new messages, and it automatically inherits the server's definition of
 * "unread" (not mine, not deleted, after my read marker).
 */

/** Total unread across every chat, for the tab title and favicon badge. */
export function useUnreadTotal(chats: ChatSummary[]): number {
  return useMemo(
    () => chats.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0),
    [chats]
  );
}

/**
 * Reflect the unread total in the document title and favicon.
 *
 * The title is the one notification channel that needs no permission and works
 * everywhere, so it is not gated behind the Notification API at all.
 */
export function useUnreadBadge(total: number) {
  useEffect(() => {
    if (typeof document === "undefined") return;

    const base = "MatChat";
    document.title = total > 0 ? `(${total > 99 ? "99+" : total}) ${base}` : base;

    // The favicon is drawn rather than swapped between static files so the count
    // itself is visible, and so it follows the accent colour used elsewhere.
    const link =
      document.querySelector<HTMLLinkElement>("link[rel='icon']") ??
      (() => {
        const l = document.createElement("link");
        l.rel = "icon";
        document.head.appendChild(l);
        return l;
      })();

    if (total > 0) {
      const label = total > 9 ? "9+" : String(total);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#2f9bff"/><text x="16" y="22" text-anchor="middle" font-size="16" font-family="sans-serif" fill="white">M</text><circle cx="24" cy="8" r="8" fill="#ff3b30"/><text x="24" y="12" text-anchor="middle" font-size="10" font-weight="bold" font-family="sans-serif" fill="white">${label}</text></svg>`;
      link.type = "image/svg+xml";
      link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    }
    // When the count returns to zero the app-icon preference owns the favicon
    // again (see applyAppIcon in components/providers.tsx); overwriting it here
    // would fight that setting, so we only restore the title.

    return () => {
      document.title = base;
    };
  }, [total]);
}

/**
 * Raise a desktop notification when a message arrives in a chat the user is not
 * currently reading.
 *
 * Suppression rules, in order:
 *   • the very first render is only used to seed the baseline — otherwise
 *     opening the app would fire a notification for every existing unread chat;
 *   • never for a muted chat (mirrors the server-side push policy);
 *   • never for the chat that is open in a focused tab, which the user is
 *     demonstrably already reading;
 *   • never when the unread count did not actually go up.
 */
export function useMessageNotifications(args: {
  chats: ChatSummary[];
  activeChatId: string | null;
  /** Global user preference from /api/me; push is filtered server-side too. */
  enabled: boolean;
}) {
  const { chats, activeChatId, enabled } = args;

  // chatId → last seen unread count. A ref, not state: updating it must not
  // re-render, and it has to survive between effect runs.
  const seen = useRef<Map<string, number> | null>(null);

  useEffect(() => {
    const previous = seen.current;
    const next = new Map<string, number>();
    for (const c of chats) next.set(c.id, c.unreadCount ?? 0);

    // First pass: record the baseline and notify about nothing.
    if (!previous) {
      seen.current = next;
      return;
    }
    seen.current = next;

    if (!enabled) return;

    const focused = typeof document !== "undefined" && document.visibilityState === "visible";

    for (const chat of chats) {
      const before = previous.get(chat.id) ?? 0;
      const now = chat.unreadCount ?? 0;
      if (now <= before) continue;
      // isChatQuiet, not `chat.isMuted`: a snooze that has run out is no longer
      // a mute even though the row still says so until the sweep clears it.
      if (isChatQuiet(chat, Date.now())) continue;
      if (focused && chat.id === activeChatId) continue;

      const body =
        lastMessagePreview(chat.lastMessage ?? null, chat.type) ?? "New message";
      // 7.1 — the arrival tone, on its own switch. It is deliberately inside
      // the same guards as the notification: muted chats, the chat you are
      // looking at, and the first pass after load all stay silent, because a
      // sound for something you can already see is just noise.
      sounds.receive();
      void showLocalNotification({
        title: chatTitle(chat),
        body,
        chatId: chat.id,
      });
    }
  }, [chats, activeChatId, enabled]);
}
