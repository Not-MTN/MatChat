"use client";
import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toastBad } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { Trans, useT } from "@/lib/i18n";
import { chatTitle, type ChatSummary } from "@/lib/chat-format";

type Reminder = { id: string; chatId: string; messageId: string; remindAt: string };
type Call = { id: string; chatId: string; callerId: string; recipientId: string; withVideo: boolean; startedAt: string; answeredAt: string | null; declinedAt: string | null; endedAt: string | null; callerName: string | null; callerDisplayName: string | null; callerUsername: string; recipientName: string | null; recipientDisplayName: string | null; recipientUsername: string };
type Activity = { messages: { id: string; chatId: string; createdAt: string; sender: string; mention: boolean; reply: boolean }[]; games: { id: string; chatId: string; kind: string; updatedAt: string }[] };
type Tab = "activity" | "calls" | "reminders";
async function get<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("Unable to load activity");
  return response.json() as Promise<T>;
}

/** A menu sheet, not another top-level tab. Activity is recent, not an unread ledger. */
export function RemindersInbox({ open, onClose, onOpenMessage, userId, chats, initialTab = "activity", chatFilter }: {
  open: boolean; onClose: () => void; onOpenMessage: (chatId: string, messageId: string) => void;
  userId: string | null; chats: ChatSummary[]; initialTab?: Tab; chatFilter?: string | null;
}) {
  const t = useT();
  const cache = useQueryClient();
  const [now, setNow] = useState(0);
  useEffect(() => { const tick = () => setNow(Date.now()); tick(); const timer = window.setInterval(tick, 10_000); return () => window.clearInterval(timer); }, []);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [selectedChat, setSelectedChat] = useState(chatFilter ?? "");
  const reminders = useQuery({ queryKey: ["reminders", userId], enabled: open && !!userId, staleTime: 0,
    queryFn: () => get<{ reminders: Reminder[] }>("/api/reminders") });
  const calls = useQuery({ queryKey: ["call-history", userId, selectedChat], enabled: open && !!userId, staleTime: 0,
    queryFn: () => get<{ calls: Call[] }>(`/api/calls/history${selectedChat ? `?chatId=${encodeURIComponent(selectedChat)}` : ""}`) });
  const activity = useQuery({ queryKey: ["recent-activity", userId], enabled: open && !!userId, staleTime: 0,
    queryFn: () => get<Activity>("/api/activity") });
  const remove = async (id: string) => {
    try {
      const res = await fetch("/api/reminders", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      if (!res.ok) throw new Error();
      await cache.invalidateQueries({ queryKey: ["reminders", userId] });
    } catch { toastBad("Could not remove reminder."); }
  };
  const openMessage = (chatId: string, messageId: string) => { onClose(); onOpenMessage(chatId, messageId); };
  const chatName = (id: string) => { const c = chats.find((item) => item.id === id); return c ? chatTitle(c) : t("Conversation"); };
  return <Modal open={open} onClose={onClose} label={t("Activity")}>
    <div className="p-4 text-ink">
      <h2 className="text-base font-semibold"><Trans text="Activity" /></h2>
      <div className="mt-3 flex gap-1 rounded-xl bg-panel-2 p-1" role="tablist" aria-label={t("Activity sections")}>
        {(["activity", "calls", "reminders"] as const).map((item) => <button key={item} type="button" role="tab" aria-selected={tab === item}
          onClick={() => setTab(item)} className={`min-h-11 flex-1 rounded-lg px-2 text-sm ${tab === item ? "bg-accent text-white" : "text-mist"}`}>{t(item === "activity" ? "Recent" : item === "calls" ? "Calls" : "Reminders")}</button>)}
      </div>
      <div className="mt-2 max-h-[55vh] overflow-y-auto" role="tabpanel">
        {tab === "activity" && <>
          <p className="py-2 text-xs text-mist"><Trans text="Recent mentions, replies, game turns and unanswered calls. This is not an unread list." /></p>
          {(activity.isError || calls.isError) && <button type="button" className="min-h-11 text-danger" onClick={() => { void activity.refetch(); void calls.refetch(); }}><Trans text="Could not load activity. Try again." /></button>}
          {activity.isLoading && <p className="py-3 text-sm text-mist"><Trans text="Loading…" /></p>}
          {activity.data?.games.map((game) => <button key={game.id} type="button" className="block min-h-11 w-full border-b border-line py-2 text-start text-sm" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent("matchat:open-game", { detail: { gameId: game.id } })); }}>
            <span className="block font-medium"><Trans text="Your turn" /> · {game.kind}</span><span className="text-xs text-mist">{chatName(game.chatId)}</span>
          </button>)}
          {calls.data?.calls.filter((call) => call.recipientId === userId && !call.answeredAt && !call.declinedAt && (call.endedAt || now - Date.parse(call.startedAt) >= 40_000)).slice(0, 15).map((call) => <button type="button" key={call.id} onClick={() => { setSelectedChat(call.chatId); setTab("calls"); }} className="block min-h-11 w-full border-b border-line py-2 text-start text-sm">
            <span className="block font-medium"><Trans text="Unanswered call" /> · {call.callerDisplayName || call.callerName || call.callerUsername}</span><span className="text-xs text-mist">{new Date(call.startedAt).toLocaleString()}</span>
          </button>)}
          {activity.data?.messages.map((item) => <button type="button" key={item.id} onClick={() => openMessage(item.chatId, item.id)} className="block min-h-11 w-full border-b border-line py-2 text-start text-sm">
            <span className="block font-medium">{item.sender} · {t(item.mention && item.reply ? "Mention and reply" : item.mention ? "Mention" : "Reply")}</span>
            <span className="text-xs text-mist">{chatName(item.chatId)} · {new Date(item.createdAt).toLocaleString()}</span>
          </button>)}
          {activity.data && !activity.data.messages.length && !activity.data.games.length && !calls.data?.calls.some((c) => c.recipientId === userId && !c.answeredAt && !c.declinedAt && (c.endedAt || now - Date.parse(c.startedAt) >= 40_000)) && <p className="py-4 text-sm text-mist"><Trans text="No recent activity." /></p>}
        </>}
        {tab === "calls" && <>
          <label className="block py-2 text-xs text-mist">{t("Conversation")}
            <select className="mc-input mt-1" value={selectedChat} onChange={(e) => setSelectedChat(e.target.value)}><option value="">{t("All conversations")}</option>{chats.filter((c) => c.type === "direct").map((c) => <option value={c.id} key={c.id}>{chatTitle(c)}</option>)}</select>
          </label>
          <p className="py-1 text-xs text-mist"><Trans text="Answered means the other person joined; audio quality is not recorded." /></p>
          {calls.isError && <button type="button" onClick={() => void calls.refetch()} className="min-h-11 text-danger"><Trans text="Could not load calls. Try again." /></button>}
          {calls.data?.calls.length === 0 && <p className="py-4 text-sm text-mist"><Trans text="No calls yet." /></p>}
          {calls.data?.calls.map((call) => {
            const outgoing = call.callerId === userId;
            const peerId = outgoing ? call.recipientId : call.callerId;
            const name = outgoing ? (call.recipientDisplayName || call.recipientName || call.recipientUsername) : (call.callerDisplayName || call.callerName || call.callerUsername);
            const status = call.answeredAt ? "Answered" : call.declinedAt ? "Declined" : call.endedAt || now - Date.parse(call.startedAt) >= 40_000 ? "Unanswered" : "Calling…";
            return <div key={call.id} className="flex items-center gap-2 border-b border-line py-2 text-sm">
              <div className="min-w-0 flex-1"><span className="block truncate font-medium">{name} · {t(status)}</span><span className="text-xs text-mist">{t(outgoing ? "Outgoing" : "Incoming")} · {new Date(call.startedAt).toLocaleString()}</span></div>
              <button type="button" className="min-h-11 rounded-lg px-3 text-accent" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent("matchat:start-call", { detail: { chatId: call.chatId, peerId, withVideo: call.withVideo } })); }}><Trans text="Call back" /></button>
            </div>;
          })}
        </>}
        {tab === "reminders" && <>
          <p className="py-2 text-xs text-mist"><Trans text="Tap a reminder to open its message. Notifications may be delayed or unavailable." /></p>
          {reminders.isLoading && <p className="py-4 text-sm text-mist"><Trans text="Loading…" /></p>}
          {reminders.isError && <button type="button" onClick={() => void reminders.refetch()} className="min-h-11 text-sm text-danger"><Trans text="Could not load reminders. Try again." /></button>}
          {reminders.data?.reminders.length === 0 && <p className="py-4 text-sm text-mist"><Trans text="No reminders yet." /></p>}
          <ul>{reminders.data?.reminders.map((item) => <li key={item.id} className="flex items-center border-b border-line">
            <button type="button" onClick={() => openMessage(item.chatId, item.messageId)} className="min-h-11 min-w-0 flex-1 py-3 text-start text-sm hover:text-accent"><span className="block">{chatName(item.chatId)} · {new Date(item.remindAt).toLocaleString()}</span><span className="text-xs text-mist">{new Date(item.remindAt).getTime() <= now ? t("Due") : t("Upcoming")}</span></button>
            <button type="button" onClick={() => void remove(item.id)} aria-label={t("Remove reminder")} className="min-h-11 min-w-11 text-mist hover:text-danger">×</button>
          </li>)}</ul>
        </>}
      </div>
      <button type="button" onClick={onClose} className="mt-3 min-h-11 px-2 text-sm text-mist"><Trans text="Close" /></button>
    </div>
  </Modal>;
}
