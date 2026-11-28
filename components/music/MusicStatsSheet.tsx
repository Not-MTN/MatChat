"use client";

import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { useFormat, useT } from "@/lib/i18n";
import { useChats } from "@/lib/chat-queries";
import { chatTitle } from "@/lib/chat-format";
import { playMusicTrack, useMusicStats } from "@/lib/music/client";
import {
  CameraStoryIcon,
  CloseXIcon,
  CommentBubbleIcon,
  SparklePrismIcon,
} from "@/components/ui/AppIcons";
import { Artwork } from "./MiniPlayerBar";

export function MusicStatsSheet({
  open,
  onClose,
  onOpenArtist,
}: {
  open: boolean;
  onClose: () => void;
  onOpenArtist?: (artist: string) => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [range, setRange] = useState<"7d" | "30d" | "all">("30d");
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const [sharingBusy, setSharingBusy] = useState(false);
  const { data, isLoading } = useMusicStats(range, open);
  const { data: chats = [] } = useChats();

  if (!open) return null;
  const stats = data?.stats;
  const maxHour = Math.max(1, ...(stats?.hourlyDistribution ?? [1]));

  const postWrappedToStory = async () => {
    if (!stats || sharingBusy) return;
    setSharingBusy(true);
    try {
      const topSong = stats.topTracks[0]?.track;
      const topArtist = stats.topArtists[0]?.artist;
      const caption = `${stats.personality.title} · ${stats.estimatedMinutes.toLocaleString()} mins listened${ // locale-exempt: outbound share caption is deliberately English
        topArtist ? ` · Top Artist: ${topArtist}` : ""
      }`;
      const res = await fetch("/api/stories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: topSong ? "music" : "text",
          caption: caption.slice(0, 200),
          bgGradient: "linear-gradient(135deg, #0f172a 0%, #312e81 55%, #06b6d4 100%)",
          ...(topSong
            ? {
                trackRef: {
                  provider: topSong.provider,
                  trackId: topSong.trackId,
                },
              }
            : {}),
        }),
      });
      if (!res.ok) {
        toastBad("Could not publish Story");
        return;
      }
      toastOk("Sound Aura card posted to your 24h Story!");
      void qc.invalidateQueries({ queryKey: ["stories"] });
    } finally {
      setSharingBusy(false);
    }
  };

  const shareWrappedToChat = async (chatId: string) => {
    if (!stats || sharingBusy) return;
    setSharingBusy(true);
    try {
      const topSong = stats.topTracks[0]?.track;
      const topArtist = stats.topArtists[0]?.artist;
      const lines = [
        `**My MatChat Sound Aura (${range === "7d" ? "7 Days" : range === "30d" ? "30 Days" : "All Time"})**`,
        `> **${stats.personality.title}** — ${stats.personality.subtitle}`,
        `• **${stats.estimatedMinutes.toLocaleString()}** mins · **${stats.totalPlays}** plays · **${stats.currentStreakDays}d** streak`, // locale-exempt: outbound share caption is deliberately English
        ...(topArtist ? [`• #1 Artist: **${topArtist}**`] : []),
        ...(topSong ? [`• #1 Track: **${topSong.title}** — ${topSong.artist}`] : []),
      ];
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId,
          content: lines.join("\n"),
        }),
      });
      if (!res.ok) {
        toastBad("Could not share card");
        return;
      }
      toastOk("Shared Sound Aura card to chat!");
      setSharePickerOpen(false);
    } finally {
      setSharingBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={t("Your Listening Insights")}
      abovePlayer
      size="lg"
    >
      <div className="max-h-[86dvh] space-y-4 overflow-y-auto p-4 sm:space-y-5 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="inline-flex items-center gap-2 text-base font-bold text-ink">
            <SparklePrismIcon size={16} className="text-emerald-400" />
            <span>{t("Your Listening Insights")}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            <CloseXIcon size={14} />
          </button>
        </div>

        {/* Range Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "7d", label: "Last 7 Days" },
                { id: "30d", label: "Last 30 Days" },
                { id: "all", label: "All Time" },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`rounded-full px-3 py-1.5 text-xs font-bold transition sm:px-3.5 ${
                  range === r.id
                    ? "bg-accent text-white"
                    : "border border-line bg-inset/40 text-mist hover:text-ink"
                }`}
              >
                {t(r.label)}
              </button>
            ))}
          </div>

          {stats && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={sharingBusy}
                onClick={() => void postWrappedToStory()}
                className="inline-flex items-center gap-1.5 rounded-full bg-fuchsia-500/20 px-3 py-1.5 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/30 disabled:opacity-50"
              >
                <CameraStoryIcon size={13} />
                <span>{t("Post to Story")}</span>
              </button>
              <button
                type="button"
                disabled={sharingBusy}
                onClick={() => setSharePickerOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent/20 px-3 py-1.5 text-xs font-bold text-accent hover:bg-accent/30 disabled:opacity-50"
              >
                <CommentBubbleIcon size={13} />
                <span>{t("Share to Chat")}</span>
              </button>
            </div>
          )}
        </div>

        {/* Inline Share-to-Chat Picker */}
        {sharePickerOpen && stats && (
          <div className="rounded-2xl border border-accent/30 bg-inset/50 p-3">
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-mist">
              {t("Send your Wrapped Aura card to:")}
            </div>
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {chats
                .filter((c) => c.type !== "secret" && c.type !== "channel")
                .slice(0, 12)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={sharingBusy}
                    onClick={() => void shareWrappedToChat(c.id)}
                    className="rounded-xl border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink hover:border-accent hover:bg-hover"
                  >
                    {chatTitle(c)}
                  </button>
                ))}
            </div>
          </div>
        )}

        {isLoading || !stats ? (
          <div className="py-12 text-center text-sm text-fog">
            {t("Crunching your listening history…")}
          </div>
        ) : (
          <>
            {/* Wrapped Sound Personality Card */}
            <div
              className="relative overflow-hidden rounded-3xl border border-white/15 p-4 text-white shadow-lg sm:p-5"
              style={{
                background:
                  "linear-gradient(135deg, #065f46 0%, #0f172a 55%, #312e81 100%)",
              }}
            >
              <div className="text-[11px] font-bold uppercase tracking-widest text-emerald-300">
                {t("MatChat Sound Persona")}
              </div>
              <div className="mt-1 text-xl font-black sm:text-2xl">
                {stats.personality.title}
              </div>
              <p className="mt-1 text-xs text-white/80">{stats.personality.subtitle}</p>

              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-2.5">
                <div className="rounded-2xl bg-black/30 p-2.5 sm:p-3">
                  <div className="text-lg font-black text-emerald-300 sm:text-xl">
                    {fmt.number(stats.estimatedMinutes)}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Minutes Listened")}</div>
                </div>
                <div className="rounded-2xl bg-black/30 p-2.5 sm:p-3">
                  <div className="text-lg font-black text-cyan-300 sm:text-xl">
                    {fmt.number(stats.totalPlays)}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Songs Played")}</div>
                </div>
                <div className="rounded-2xl bg-black/30 p-2.5 sm:p-3">
                  <div className="text-lg font-black text-amber-300 sm:text-xl">
                    {stats.currentStreakDays}d
                  </div>
                  <div className="text-[11px] text-white/75">
                    {t("Streak")} ({t("Best")} {stats.bestStreakDays}d)
                  </div>
                </div>
                <div className="rounded-2xl bg-black/30 p-2.5 sm:p-3">
                  <div className="text-lg font-black text-purple-300 sm:text-xl">
                    {stats.uniqueArtists}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Unique Artists")}</div>
                </div>
              </div>
            </div>

            {/* 24-Hour Listening Rhythm */}
            <div className="rounded-2xl border border-line bg-inset/40 p-3.5 sm:p-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-mist">
                  {t("24-Hour Listening Rhythm (UTC)")}
                </span>
                <span className="text-fog">
                  {stats.savedCount} {t("liked songs")}
                </span>
              </div>
              <div className="flex h-16 items-end gap-0.5 pt-2 sm:h-20 sm:gap-1">
                {stats.hourlyDistribution.map((count, hr) => {
                  const pct = Math.max(8, Math.round((count / maxHour) * 100));
                  return (
                    <div
                      key={hr}
                      title={`${String(hr).padStart(2, "0")}:00 — ${count} plays`}
                      className="flex-1 rounded-t bg-accent/75 transition-colors hover:bg-accent"
                      style={{ height: `${pct}%`, opacity: count > 0 ? 1 : 0.2 }}
                    />
                  );
                })}
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-fog">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>

            {/* Top Tracks & Top Artists */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                  {t("Top Songs")}
                </h4>
                {stats.topTracks.length === 0 ? (
                  <p className="text-xs text-fog">{t("No plays in this period yet.")}</p>
                ) : (
                  <div className="space-y-1.5">
                    {stats.topTracks.map((item, i) => (
                      <button
                        key={`${item.track.provider}:${item.track.trackId}`}
                        type="button"
                        onClick={() => void playMusicTrack(item.track, "library")}
                        className="flex w-full items-center gap-2.5 rounded-xl border border-line bg-inset/30 p-2 text-start hover:bg-hover"
                      >
                        <span className="w-4 text-center font-mono text-xs text-fog">
                          {i + 1}
                        </span>
                        {item.track.artworkUrl ? (
                          <Artwork track={item.track} size={36} />
                        ) : null}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-ink">
                            {item.track.title}
                          </div>
                          <div className="truncate text-[11px] text-mist">
                            {item.track.artist}
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-bold text-accent">
                          {item.playCount}×
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                  {t("Top Artists")}
                </h4>
                {stats.topArtists.length === 0 ? (
                  <p className="text-xs text-fog">{t("No artists in this period yet.")}</p>
                ) : (
                  <div className="space-y-1.5">
                    {stats.topArtists.map((item, i) => (
                      <button
                        key={item.artist}
                        type="button"
                        onClick={() => {
                          if (onOpenArtist) {
                            onClose();
                            onOpenArtist(item.artist);
                          }
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl border border-line bg-inset/30 p-2 text-start hover:bg-hover"
                      >
                        <span className="w-4 text-center font-mono text-xs text-fog">
                          {i + 1}
                        </span>
                        {item.artworkUrl ? (
                          <Artwork
                            track={{
                              provider: "matchat",
                              trackId: `art:${item.artist}`,
                              title: item.artist,
                              artist: item.artist,
                              artworkUrl: item.artworkUrl,
                            }}
                            size={36}
                            className="rounded-full"
                          />
                        ) : (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/20 text-xs font-bold text-accent">
                            {item.artist.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0 flex-1 truncate text-xs font-bold text-ink">
                          {item.artist}
                        </div>
                        <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-bold text-accent">
                          {item.playCount} {t("plays")}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
