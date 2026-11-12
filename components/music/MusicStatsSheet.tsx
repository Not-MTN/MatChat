"use client";

import React, { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import { playMusicTrack, useMusicStats } from "@/lib/music/client";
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
  const [range, setRange] = useState<"7d" | "30d" | "all">("30d");
  const { data, isLoading } = useMusicStats(range, open);

  if (!open) return null;
  const stats = data?.stats;
  const maxHour = Math.max(1, ...(stats?.hourlyDistribution ?? [1]));

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={t("Your Listening Insights")}
      abovePlayer
      size="lg"
    >
      <div className="space-y-5 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">{t("Your Listening Insights")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
        {/* Range Switcher */}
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
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                range === r.id
                  ? "bg-accent text-white"
                  : "border border-line bg-inset/40 text-mist hover:text-ink"
              }`}
            >
              {t(r.label)}
            </button>
          ))}
        </div>

        {isLoading || !stats ? (
          <div className="py-12 text-center text-sm text-fog">
            {t("Crunching your listening history…")}
          </div>
        ) : (
          <>
            {/* Wrapped Sound Personality Card */}
            <div
              className="rounded-3xl border border-white/15 p-5 text-white shadow-lg"
              style={{
                background:
                  "linear-gradient(135deg, #065f46 0%, #0f172a 55%, #312e81 100%)",
              }}
            >
              <div className="text-[11px] font-bold uppercase tracking-widest text-emerald-300">
                {t("MatChat Sound Persona")}
              </div>
              <div className="mt-1 text-2xl font-black">{stats.personality.title}</div>
              <p className="mt-1 text-xs text-white/80">{stats.personality.subtitle}</p>

              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-2xl bg-black/30 p-3">
                  <div className="text-xl font-black text-emerald-300">
                    {stats.estimatedMinutes.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Minutes Listened")}</div>
                </div>
                <div className="rounded-2xl bg-black/30 p-3">
                  <div className="text-xl font-black text-cyan-300">
                    {stats.totalPlays.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Songs Played")}</div>
                </div>
                <div className="rounded-2xl bg-black/30 p-3">
                  <div className="text-xl font-black text-amber-300">
                    {stats.currentStreakDays}d
                  </div>
                  <div className="text-[11px] text-white/75">
                    {t("Streak")} ({t("Best")} {stats.bestStreakDays}d)
                  </div>
                </div>
                <div className="rounded-2xl bg-black/30 p-3">
                  <div className="text-xl font-black text-purple-300">
                    {stats.uniqueArtists}
                  </div>
                  <div className="text-[11px] text-white/75">{t("Unique Artists")}</div>
                </div>
              </div>
            </div>

            {/* 24-Hour Listening Rhythm */}
            <div className="rounded-2xl border border-line bg-inset/40 p-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-mist">
                  {t("24-Hour Listening Rhythm (UTC)")}
                </span>
                <span className="text-fog">
                  {stats.savedCount} {t("liked songs")}
                </span>
              </div>
              <div className="flex h-20 items-end gap-1 pt-2">
                {stats.hourlyDistribution.map((count, hr) => {
                  const pct = Math.max(8, Math.round((count / maxHour) * 100));
                  return (
                    <div
                      key={hr}
                      title={`${String(hr).padStart(2, "0")}:00 — ${count} plays`}
                      className="flex-1 rounded-t bg-accent/75 transition-all hover:bg-accent"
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
