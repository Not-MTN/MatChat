"use client";

import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import { subscribeRealtime } from "@/lib/realtime-client";
import { setActiveChatTopic, useActiveChatTopic } from "@/lib/active-topic-store";
import { toast } from "sonner";
import type { GroupEventDto, GroupTopicDto } from "@/lib/group-platform";
import {
  CalendarEventIcon,
  CloseXIcon,
  LockClosedIcon,
  ShieldModIcon,
} from "@/components/ui/AppIcons";

export function GroupTopicsBar({ chatId }: { chatId: string | null }) {
  const t = useT();
  const qc = useQueryClient();
  const activeTopicId = useActiveChatTopic(chatId);

  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [modOpen, setModOpen] = useState(false);

  // New topic state
  const [topicName, setTopicName] = useState("");
  const [topicIcon, setTopicIcon] = useState("#");
  const [topicAdminOnly, setTopicAdminOnly] = useState(false);

  // New event state
  const [eventTitle, setEventTitle] = useState("");
  const [eventDesc, setEventDesc] = useState("");
  const [eventKind, setEventKind] = useState<"hangout" | "voice" | "listening" | "game">("hangout");
  const [eventStartsInHours, setEventStartsInHours] = useState(2);

  // Moderation draft overrides (null falls back to fetched modQ.data)
  const [slowmodeDraft, setSlowmodeDraft] = useState<number | null>(null);
  const [automodDraft, setAutomodDraft] = useState<string | null>(null);

  const topicsQ = useQuery({
    queryKey: ["group-topics", chatId],
    enabled: Boolean(chatId),
    staleTime: 20_000,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/topics`, {
        cache: "no-store",
      });
      if (!res.ok) return { topics: [] as GroupTopicDto[], canManage: false };
      return (await res.json()) as {
        topics: GroupTopicDto[];
        canManage: boolean;
      };
    },
  });

  const eventsQ = useQuery({
    queryKey: ["group-events", chatId],
    enabled: Boolean(chatId),
    staleTime: 25_000,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/events`, {
        cache: "no-store",
      });
      if (!res.ok) return { events: [] as GroupEventDto[], canManage: false };
      return (await res.json()) as {
        events: GroupEventDto[];
        canManage: boolean;
      };
    },
  });

  const modQ = useQuery({
    queryKey: ["group-moderation", chatId],
    enabled: Boolean(chatId) && modOpen,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/moderation`, {
        cache: "no-store",
      });
      if (!res.ok) return { slowmodeSeconds: 0, automodWords: [] as string[], canManage: false };
      return (await res.json()) as {
        slowmodeSeconds: number;
        automodWords: string[];
        canManage: boolean;
      };
    },
  });

  const slowmodeSec = slowmodeDraft ?? modQ.data?.slowmodeSeconds ?? 0;
  const automodInput = automodDraft ?? (modQ.data?.automodWords.join(", ") ?? "");

  useEffect(() => {
    if (!chatId) return;
    return subscribeRealtime((ev) => {
      if (ev.chatId === chatId && ev.type === "chat") {
        void qc.invalidateQueries({ queryKey: ["group-topics", chatId] });
        void qc.invalidateQueries({ queryKey: ["group-events", chatId] });
      }
    });
  }, [chatId, qc]);

  if (!chatId) return null;

  const topics = topicsQ.data?.topics ?? [];
  const canManage = Boolean(topicsQ.data?.canManage);
  const events = eventsQ.data?.events ?? [];

  const handleCreateTopic = async () => {
    if (!topicName.trim()) return;
    const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/topics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: topicName.trim(),
        icon: topicIcon.trim() || "#",
        adminOnly: topicAdminOnly,
      }),
    });
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) {
      toast.error(data?.error || t("Could not create topic"));
      return;
    }
    setTopicName("");
    setNewTopicOpen(false);
    void qc.invalidateQueries({ queryKey: ["group-topics", chatId] });
    toast.success(t("Topic created"));
  };

  const handleDeleteTopic = async (tid: string) => {
    await fetch(`/api/groups/${encodeURIComponent(chatId)}/topics`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topicId: tid }),
    });
    if (activeTopicId === tid) setActiveChatTopic(chatId, null);
    void qc.invalidateQueries({ queryKey: ["group-topics", chatId] });
  };

  const handleCreateEvent = async () => {
    if (!eventTitle.trim()) return;
    const startsAt = new Date(Date.now() + eventStartsInHours * 3600_000).toISOString();
    const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: eventTitle.trim(),
        description: eventDesc.trim() || undefined,
        kind: eventKind,
        startsAt,
      }),
    });
    if (!res.ok) {
      toast.error(t("Could not schedule event"));
      return;
    }
    setEventTitle("");
    setEventDesc("");
    void qc.invalidateQueries({ queryKey: ["group-events", chatId] });
    toast.success(t("Event scheduled!"));
  };

  const handleRsvp = async (eventId: string, status: "going" | "interested" | "none") => {
    await fetch(`/api/groups/${encodeURIComponent(chatId)}/events`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId, status }),
    });
    void qc.invalidateQueries({ queryKey: ["group-events", chatId] });
  };

  const handleSaveModeration = async () => {
    const words = automodInput
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean);
    const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/moderation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slowmodeSeconds: slowmodeSec,
        automodWords: words,
      }),
    });
    if (!res.ok) {
      toast.error(t("Could not save moderation settings"));
      return;
    }
    toast.success(t("Moderation settings saved"));
    setModOpen(false);
  };

  return (
    <>
      <div
        className="flex items-center justify-between gap-2 border-b border-line/60 bg-panel/75 px-3 py-1.5 backdrop-blur-sm"
        data-group-topics-bar=""
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            onClick={() => setActiveChatTopic(chatId, null)}
            className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold transition ${
              activeTopicId === null
                ? "bg-accent text-white shadow-sm"
                : "bg-panel-2 text-mist hover:text-ink"
            }`}
          >
            # {t("general")}
          </button>
          {topics.map((tp) => {
            const active = activeTopicId === tp.id;
            return (
              <button
                key={tp.id}
                type="button"
                onClick={() => setActiveChatTopic(chatId, tp.id)}
                className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold transition ${
                  active
                    ? "bg-accent text-white shadow-sm"
                    : "bg-panel-2 text-mist hover:text-ink"
                }`}
              >
                <span>{tp.icon || "#"}</span>
                <span>{tp.name}</span>
                {tp.adminOnly && (
                  <span title={t("Announcement topic")} className="inline-flex opacity-85">
                    <LockClosedIcon size={11} />
                  </span>
                )}
              </button>
            );
          })}
          {canManage && (
            <button
              type="button"
              onClick={() => setNewTopicOpen(true)}
              className="shrink-0 rounded-full border border-dashed border-line px-2 py-0.5 text-[11px] font-bold text-mist hover:border-accent hover:text-accent"
            >
              + {t("Topic")}
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setEventsOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-panel-2 px-2.5 py-1 text-[11px] font-bold text-ink hover:bg-hover"
          >
            <CalendarEventIcon size={12} className="text-accent" />
            <span>
              {t("Events")}
              {events.length > 0 ? ` (${events.length})` : ""}
            </span>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setModOpen(true)}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-panel-2 px-2.5 py-1 text-[11px] font-bold text-ink hover:bg-hover"
              title={t("Slowmode & AutoMod")}
            >
              <ShieldModIcon size={12} className="text-amber-400" />
              <span>{t("Mod")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Create / Manage Topics Modal */}
      {newTopicOpen && (
        <Modal
          open={newTopicOpen}
          onClose={() => setNewTopicOpen(false)}
          label={t("Group #Topics")}
          abovePlayer
          size="md"
        >
          <div className="space-y-4 p-5">
            <h3 className="text-base font-extrabold text-ink">
              # {t("Manage Group Topics")}
            </h3>
            <div className="flex gap-2">
              <input
                value={topicIcon}
                onChange={(e) => setTopicIcon(e.target.value.slice(0, 4))}
                placeholder="#"
                className="mc-input w-14 text-center"
              />
              <input
                value={topicName}
                onChange={(e) => setTopicName(e.target.value.slice(0, 36))}
                placeholder={t("music, clips, announcements…")}
                className="mc-input flex-1"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={topicAdminOnly}
                onChange={(e) => setTopicAdminOnly(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>{t("Admins only (Announcement channel)")}</span>
            </label>
            <button
              type="button"
              onClick={() => void handleCreateTopic()}
              className="w-full rounded-xl bg-accent py-2 text-xs font-bold text-white"
            >
              {t("Create Topic")}
            </button>
            {topics.length > 0 && (
              <div className="space-y-1.5 border-t border-line pt-3">
                {topics.map((tp) => (
                  <div
                    key={tp.id}
                    className="flex items-center justify-between rounded-xl bg-inset/40 px-3 py-2 text-xs"
                  >
                    <span className="font-bold text-ink">
                      {tp.icon} {tp.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteTopic(tp.id)}
                      className="text-danger hover:underline"
                    >
                      {t("Delete")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Scheduled Group Events Modal */}
      {eventsOpen && (
        <Modal
          open={eventsOpen}
          onClose={() => setEventsOpen(false)}
          label={t("Scheduled Group Events")}
          abovePlayer
          size="md"
        >
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
                <CalendarEventIcon size={17} className="text-accent" />
                <span>{t("Scheduled Group Events")}</span>
              </h3>
              <button
                type="button"
                onClick={() => setEventsOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
                aria-label={t("Close")}>
                <CloseXIcon size={15} />
              </button>
            </div>

            <div className="space-y-2 rounded-2xl border border-line bg-inset/40 p-3">
              <input
                value={eventTitle}
                onChange={(e) => setEventTitle(e.target.value)}
                placeholder={t("Event title (e.g. Friday Hokm Night)")}
                className="mc-input w-full"
              />
              <input
                value={eventDesc}
                onChange={(e) => setEventDesc(e.target.value)}
                placeholder={t("Optional details…")}
                className="mc-input w-full"
              />
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={eventKind}
                  onChange={(e) => setEventKind(e.target.value as typeof eventKind)}
                  className="mc-input text-xs"
                >
                  <option value="hangout">{t("Hangout")}</option>
                  <option value="voice">{t("Voice Lounge")}</option>
                  <option value="listening">{t("Listening Party")}</option>
                  <option value="game">{t("Game Night")}</option>
                </select>
                <select
                  value={eventStartsInHours}
                  onChange={(e) => setEventStartsInHours(Number(e.target.value))}
                  className="mc-input text-xs"
                >
                  <option value={1}>{t("In 1 hour")}</option>
                  <option value={2}>{t("In 2 hours")}</option>
                  <option value={6}>{t("Tonight (+6h)")}</option>
                  <option value={24}>{t("Tomorrow (+24h)")}</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleCreateEvent()}
                  className="ms-auto rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white"
                >
                  + {t("Schedule")}
                </button>
              </div>
            </div>

            <div className="max-h-64 space-y-2 overflow-y-auto">
              {events.length === 0 ? (
                <p className="py-4 text-center text-xs text-fog">
                  {t("No upcoming events scheduled yet.")}
                </p>
              ) : (
                events.map((ev) => (
                  <div
                    key={ev.id}
                    className="space-y-2 rounded-2xl border border-line bg-panel p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-extrabold text-ink">{ev.title}</div>
                        {ev.description && (
                          <div className="text-xs text-mist">{ev.description}</div>
                        )}
                        <div className="mt-1 text-[11px] text-fog">
                          🕒 {new Date(ev.startsAt).toLocaleString()}
                        </div>
                      </div>
                      <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-bold uppercase text-accent">
                        {ev.kind}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void handleRsvp(
                            ev.id,
                            ev.myStatus === "going" ? "none" : "going"
                          )
                        }
                        className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                          ev.myStatus === "going"
                            ? "bg-emerald-500 text-white"
                            : "bg-panel-2 text-ink hover:bg-hover"
                        }`}
                      >
                        ✅ {t("Going")} ({ev.goingCount})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleRsvp(
                            ev.id,
                            ev.myStatus === "interested" ? "none" : "interested"
                          )
                        }
                        className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                          ev.myStatus === "interested"
                            ? "bg-amber-500 text-white"
                            : "bg-panel-2 text-ink hover:bg-hover"
                        }`}
                      >
                        ⭐ {t("Interested")} ({ev.interestedCount})
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Slowmode & AutoMod Modal */}
      {modOpen && (
        <Modal
          open={modOpen}
          onClose={() => setModOpen(false)}
          label={t("Slowmode & AutoMod")}
          abovePlayer
          size="md"
        >
          <div className="space-y-4 p-5">
            <h3 className="text-base font-extrabold text-ink">
              🛡 {t("Group Slowmode & AutoMod")}
            </h3>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-ink">
                ⏱ {t("Slowmode Cooldown")}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[0, 5, 10, 30, 60, 300].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setSlowmodeDraft(sec)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                      slowmodeSec === sec
                        ? "bg-accent text-white"
                        : "border border-line bg-inset/40 text-mist"
                    }`}
                  >
                    {sec === 0 ? t("Off") : `${sec}s`}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-ink">
                🚫 {t("AutoMod Blocked Keywords (comma-separated)")}
              </label>
              <textarea
                value={automodInput}
                onChange={(e) => setAutomodDraft(e.target.value)}
                rows={3}
                placeholder={t("spamlink, spoilerword, toxicphrase…")}
                className="mc-input w-full resize-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleSaveModeration()}
              className="w-full rounded-xl bg-accent py-2.5 text-xs font-bold text-white"
            >
              {t("Save Moderation Rules")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
