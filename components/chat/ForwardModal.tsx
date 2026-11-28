"use client";
import { useT as useUiText } from "@/lib/i18n";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React, { useMemo, useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import type { MessageRow } from "@/lib/chat-format";
import { canPostInChat, chatTitle } from "@/lib/chat-format";
import { useChats, useForwardMessage } from "@/lib/chat-queries";
import { MAX_FORWARD_TARGETS } from "@/lib/constants";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * "Forward to…" — pick the chats a message should be copied into.
 *
 * Chats the user cannot post in (a broadcast channel they only subscribe to)
 * are filtered out rather than shown-and-rejected: the server refuses them
 * anyway, so offering them would only produce a confusing error. That filtering
 * is a convenience, not the security boundary — POST /api/messages/[id]/forward
 * re-checks every target.
 */
export function ForwardModal({
  open,
  onClose,
  messages,
  currentUserId,
  onForwarded,
}: {
  open: boolean;
  onClose: () => void;
  /** The message(s) being forwarded. Sent one call per message. */
  messages: MessageRow[];
  currentUserId?: string;
  onForwarded?: (chatId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const { data: chats } = useChats();
  const forward = useForwardMessage();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();

  const targets = useMemo(() => {
    const list = (chats ?? []).filter((c) =>
      canPostInChat(c.type, !!currentUserId && c.createdBy === currentUserId)
    );
    if (!q) return list;
    return list.filter((c) => {
      const title = chatTitle(c).toLowerCase();
      return title.includes(q) || (c.peer?.username.toLowerCase() ?? "").includes(q);
    });
  }, [chats, currentUserId, q]);

  const toggle = (chatId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(chatId)) next.delete(chatId);
      else if (next.size < MAX_FORWARD_TARGETS) next.add(chatId);
      else toastInfo(`You can forward to at most ${MAX_FORWARD_TARGETS} chats at once`);
      return next;
    });
  };

  const close = () => {
    setSelected(new Set());
    setQuery("");
    onClose();
  };

  const submit = async () => {
    const chatIds = [...selected];
    if (chatIds.length === 0 || forward.isPending) return;

    // Timed media never leaves its chat — the server refuses it too, but
    // filtering here means one sealed tile can't fail an otherwise-valid batch.
    const forwardable = messages.filter((m) => !m.timedSeconds && !m.deletedAt);
    if (forwardable.length === 0) {
      toastInfo("Timed media can't be forwarded");
      return;
    }

    try {
      // Oldest-first so a multi-message forward keeps its original order in the
      // destination thread.
      for (const message of forwardable) {
        await forward.mutateAsync({ messageId: message.id, chatIds });
      }
      const n = forwardable.length;
      toastOk(
        `Forwarded ${n > 1 ? `${n} messages` : "message"} to ${chatIds.length} ${
          chatIds.length === 1 ? "chat" : "chats"
        }`
      );
      if (chatIds.length === 1) onForwarded?.(chatIds[0]);
      close();
    } catch (err) {
      toastBad("Couldn't forward that", { description: (err as Error)?.message });
    }
  };

  return (
    <Modal open={open} onClose={close}>
      {/* Built only while open. This modal is mounted (closed) under every
          chat, and the composer re-renders the window on each keystroke: the
          full target list — one row per chat, avatar and all — was being
          rebuilt and thrown away by <Modal> on every character typed. <Modal>
          itself stays mounted so its back-button and focus bookkeeping still
          sees the open→closed edge. */}
      {open && (
        <div className="flex max-h-[80vh] flex-col">
          <div className="border-b border-line/60 px-4 py-3">
            <h2 className="text-[16px] font-bold text-ink">
              <PersianText text={"Forward"} /> {messages.length > 1 ? `${messages.length} messages` : localizedUi("message")}
            </h2>
            <p className="mt-0.5 text-xs text-mist"><PersianText text={"Choose where to send a copy."} /></p>
          </div>

          <div className="px-4 pt-3">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              dir="auto" placeholder={translateStaticLabel("Search chats")}
              aria-label={translateStaticLabel("Search chats to forward to")}
              className="w-full rounded-xl bg-panel-2 px-3.5 py-2.5 text-[15px] text-ink placeholder:text-fog transition-shadow focus:outline-none focus:ring-2 focus:ring-accent/40 focus:shadow-sm"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {!chats ? (
              <RowSkeletonList rows={6} avatarSize={40} />
            ) : targets.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-fog">
                {q ? `No chats match “${query}”.` : localizedUi("No chats you can post in.")}
              </div>
            ) : (
              <ul>
                {targets.map((chat) => {
                  const title = chatTitle(chat);
                  const isOn = selected.has(chat.id);
                  return (
                    <li key={chat.id}>
                      <button
                        role="checkbox"
                        aria-checked={isOn}
                        onClick={() => toggle(chat.id)}
                        className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition-colors hover:bg-hover"
                      >
                        <Avatar label={title} src={chat.peer?.image ?? chat.image} size={40} />
                        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">
                          {title}
                        </span>
                        <span
                          aria-hidden
                          className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full border transition-colors ${
                            isOn ? "border-accent bg-accent text-white" : "border-line text-transparent"
                          }`}
                        >
                          <TickGlyph />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line/60 px-4 py-3">
            <button
              onClick={close}
              className="rounded-xl px-3.5 py-2 text-sm font-semibold text-mist transition hover:text-ink"
            >
              <PersianText text={"Cancel"} />
            </button>
            <button
              onClick={submit}
              disabled={selected.size === 0 || forward.isPending}
              className="rounded-xl bg-gradient-to-r from-accent to-accent-strong px-3.5 py-2 text-sm font-semibold text-white shadow-md transition hover:shadow-lg hover:brightness-110 disabled:opacity-50"
            >
              {forward.isPending
                ? localizedUi("Sending…")
                : `Send${selected.size ? ` (${selected.size})` : ""}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function TickGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
