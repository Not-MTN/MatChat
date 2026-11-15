"use client";
import React, { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCurrentUserId } from "@/lib/current-user";
import { chatKeys } from "@/lib/chat-queries";
import { mergeMessages, type MessageRow } from "@/lib/chat-format";
import { useT, usePlural } from "@/lib/i18n";
import { listQueuedSends, saveQueuedSend, removeQueuedSend, notifyQueueChanged, OFFLINE_SEND_CHANGED, type QueuedSend } from "@/lib/offline-send-queue";

/** One replay loop per tab. The server's idempotency key also covers other tabs. */
export function OfflineSendQueue() {
  const userId = useCurrentUserId();
  const t = useT();
  const plural = usePlural();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<QueuedSend[]>([]);
  const [open, setOpen] = useState(false);
  const replaying = React.useRef(false);

  const updateBubble = useCallback((item: QueuedSend, state: "failed" | "pending" | "removed") => {
    queryClient.setQueriesData<MessageRow[]>({ queryKey: chatKeys.messages(item.chatId) }, (rows) => {
      if (!rows) return rows;
      if (state === "removed") return rows.filter((row) => !(row.clientKey === item.clientKey && row.senderId === item.userId && row.id.startsWith("temp-")));
      return rows.map((row) => row.clientKey === item.clientKey && row.senderId === item.userId && row.id.startsWith("temp-") ? { ...row, pending: state === "pending", failed: state === "failed" } : row);
    });
  }, [queryClient]);

  const refresh = useCallback(() => {
    if (!userId) return;
    try { setItems(listQueuedSends(window.localStorage, userId)); } catch { /* storage unavailable */ }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let inFlight: AbortController | null = null;
    const replay = async () => {
      if (replaying.current || !navigator.onLine || stopped) return;
      replaying.current = true;
      try {
        const queue = listQueuedSends(window.localStorage, userId);
        for (const item of queue) {
          if (stopped || !navigator.onLine) break;
          if (item.error) break; // do not let later sends overtake a failed one
          // A user may discard an item while an earlier request is in flight.
          if (!listQueuedSends(window.localStorage, userId).some((q) => q.clientKey === item.clientKey)) continue;
          let response: Response;
          const controller = new AbortController();
          inFlight = controller;
          const timeout = window.setTimeout(() => controller.abort(), 15_000);
          try {
            response = await fetch("/api/messages", {
              method: "POST", headers: { "Content-Type": "application/json", "X-MatChat-Expected-User": userId },
              body: JSON.stringify(item.body), signal: controller.signal,
            });
          } catch { break; } finally { window.clearTimeout(timeout); inFlight = null; }
          if (stopped) break;
          if (response.ok) {
            const message = await response.json().catch(() => null) as MessageRow | null;
            if (stopped) break;
            // Only retire after a valid acknowledgement. An ambiguous response
            // stays queued and retries with the same idempotency key.
            if (!message?.id || message.chatId !== item.chatId || message.senderId !== userId) break;
            removeQueuedSend(window.localStorage, item);
            const topic = typeof item.body.topicId === "string" ? item.body.topicId : null;
            const key = topic ? [...chatKeys.messages(item.chatId), "topic", topic] : chatKeys.messages(item.chatId);
            queryClient.setQueryData<MessageRow[]>(key, (old) => old ? mergeMessages(old, [message]) : old);
            void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
            notifyQueueChanged();
          } else if (response.status === 429 || response.status >= 500) {
            break; // temporary: preserve ordering and retry later
          } else {
            const result = await response.json().catch(() => null) as { error?: unknown } | null;
            if (stopped) break;
            const error = typeof result?.error === "string" ? result.error.slice(0, 200) : `Send failed (${response.status}).`;
            if (listQueuedSends(window.localStorage, userId).some((q) => q.clientKey === item.clientKey)) {
              saveQueuedSend(window.localStorage, { ...item, error });
              updateBubble(item, "failed");
              notifyQueueChanged();
            }
            break; // retain ordering until this send is retried or removed
          }
        }
      } catch { /* storage unavailable; preserve any items we could not update */ }
      finally { replaying.current = false; if (!stopped) refresh(); }
    };
    const changed = () => { refresh(); void replay(); };
    const initial = window.setTimeout(changed, 0);
    window.addEventListener("online", changed);
    window.addEventListener("storage", changed);
    window.addEventListener(OFFLINE_SEND_CHANGED, changed);
    const interval = window.setInterval(() => void replay(), 15_000);
    return () => {
      stopped = true;
      inFlight?.abort();
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener("online", changed);
      window.removeEventListener("storage", changed);
      window.removeEventListener(OFFLINE_SEND_CHANGED, changed);
    };
  }, [userId, queryClient, refresh, updateBubble]);

  const update = (item: QueuedSend, retry: boolean) => {
    try {
      if (retry) saveQueuedSend(window.localStorage, { ...item, error: null });
      else removeQueuedSend(window.localStorage, item);
      updateBubble(item, retry ? "pending" : "removed");
      notifyQueueChanged();
      refresh();
    } catch { /* leave the existing item visible */ }
  };

  if (!items.length) return null;
  const failed = items.filter((item) => item.error).length;
  return (
    <div className="fixed bottom-12 start-3 z-[91] mb-[var(--mc-mini-player-b,0px)] max-w-[min(24rem,90vw)] rounded-xl border border-line bg-pop p-2 text-sm text-ink shadow-pop">
      <button type="button" className="min-h-11 px-2 font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
        {plural("queuedMessages", items.length)}{failed ? ` · ${plural("queuedAttention", failed)}` : ""}
      </button>
      {open && <div className="max-h-64 space-y-2 overflow-y-auto p-2" aria-label={t("Queued messages")}>
        <p className="text-xs text-mist">{t("Messages are stored on this device and retried when connected. A send already in progress may still arrive after removal.")}</p>
        {items.map((item) => <div key={item.clientKey} className="rounded-lg border border-line p-2">
          <p className="break-words">{typeof item.body.content === "string" && item.body.content ? item.body.content.slice(0, 120) : t("Attachment")}</p>
          <p className="text-xs text-mist">{item.error || t("Waiting to send")}</p>
          <div className="flex gap-2">
            {item.error && <button type="button" className="min-h-11 px-2 text-accent" onClick={() => update(item, true)}>{t("Retry")}</button>}
            <button type="button" className="min-h-11 px-2 text-danger" onClick={() => update(item, false)}>{t("Remove")}</button>
          </div>
        </div>)}
      </div>}
    </div>
  );
}
