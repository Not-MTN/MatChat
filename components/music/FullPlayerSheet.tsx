"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import { Trans, useT } from "@/lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import {
  pause,
  resume,
  next,
  prev,
  seek,
  stop,
  toggleShuffle,
  cycleRepeat,
  unlockAudio,
  usePlayerPosition,
  usePlayerState,
  setQuality,
  setVolume,
  toggleMute,
  qualityLabel,
  qualityOptions,
  getNextQueuedTrack,
  type AudioQuality,
  type MusicTrack,
} from "@/lib/player";
import { Artwork } from "./MiniPlayerBar";
import { Lyrics } from "./Lyrics";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LiveAudioVisualizer, BassShaderCanvas } from "./AudioStudioSheet";
import { setKaraokeMode, useDspState } from "@/lib/audio-dsp";
import { startSmartRadio } from "@/lib/music/client";
import {
  cacheTrackOffline,
  isTrackCachedOffline,
  removeTrackOffline,
  useOfflineTracks,
} from "@/lib/music/offline-cache";
import { PlayerScrubber } from "./PlayerScrubber";
import { loadLyrics } from "@/lib/music/lyrics-client";
import { useIsTrackSaved, useToggleSave } from "@/lib/music/client";

export function FullPlayerSheet({
  open,
  onClose,
  onShare,
  onInvite,
  onOpenQueue,
  covered = false,
}: {
  open: boolean;
  onClose: () => void;
  onShare?: (track: MusicTrack) => void;
  onInvite?: (track: MusicTrack) => void;
  onOpenQueue?: () => void;
  covered?: boolean;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const t = useT();
  const state = usePlayerState();
  const { positionMs, durationMs } = usePlayerPosition();
  const savedQ = useIsTrackSaved(state.current);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;
  const currentProvider = state.current?.provider;
  const currentTrackId = state.current?.trackId;
  const [showQuality, setShowQuality] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const dsp = useDspState();
  const qc = useQueryClient();
  useOfflineTracks();
  const prefetched = useRef("");

  useEffect(() => {
    if (!showLyrics || state.status !== "playing" || !durationMs || positionMs / durationMs < 0.75) return;
    const upcoming = getNextQueuedTrack();
    if (!upcoming) return;
    const key = `${currentProvider}:${currentTrackId}:${upcoming.provider}:${upcoming.trackId}:${state.queueIndex}`;
    if (prefetched.current === key) return;
    prefetched.current = key;
    void loadLyrics(upcoming).catch(() => {});
  }, [showLyrics, state.status, currentProvider, currentTrackId, state.queueIndex, state.queueLength, state.shuffle, state.repeat, positionMs, durationMs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (covered) return;
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement) return;
      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        if (state.status === "playing") pause();
        else void resume();
        return;
      }
      if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
        e.preventDefault();
        seek(positionMs + 10_000);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        seek(Math.max(0, positionMs - 10_000));
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose, state.status, positionMs, covered]);

  if (!open || !state.current) return null;

  const track = state.current;
  const playing = state.status === "playing" || state.status === "loading";
  const dur = durationMs || track.durationMs || 0;
  const kindLabel =
    track.provider === "itunes"
      ? "Preview · Provided courtesy of iTunes"
      : track.provider === "archive"
        ? track.license
          ? `Internet Archive · ${track.license}`
          : "Internet Archive"
        : track.provider === "jamendo"
          ? track.license
            ? `Jamendo · ${track.license}`
            : "Jamendo"
          : track.attribution || "Shared file";

  return (
    <div className="music-root fixed inset-0 z-[60]" data-full-player="" role="presentation">
      <div className="mc-backdrop fade-in absolute inset-0 backdrop-blur-[3px]" onClick={onClose} />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Now playing")}
        onClick={(e) => e.stopPropagation()}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-3xl border border-line/50 bg-panel/95 shadow-modal backdrop-blur-xl sm:bottom-auto sm:top-1/2 sm:max-h-[min(760px,90vh)] sm:-translate-y-1/2 sm:rounded-3xl"
        style={{ animation: "playerSheetIn 0.3s cubic-bezier(0.22,1,0.36,1)" }}
      >
        <BassShaderCanvas className="absolute inset-0 h-full w-full rounded-3xl" />
        <style>{`@keyframes playerSheetIn{from{transform:translateY(32px);opacity:0}to{transform:translateY(0);opacity:1}}@media(min-width:640px){@keyframes playerSheetIn{from{transform:translateY(calc(-50% + 20px));opacity:0}to{transform:translateY(-50%);opacity:1}}}`}</style>

        <div className="flex justify-center pt-3 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-line" />
        </div>

        <div className="flex items-center justify-between px-4 pb-1 pt-2 sm:pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-2 py-1 text-[13px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            {t("Close")}
          </button>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-fog">{t("Now playing")}</span>
          {onShare ? (
            <button
              type="button"
              onClick={() => onShare(track)}
              aria-label={`Share ${track.title}`}
              className="rounded-full px-2 py-1 text-[13px] font-semibold text-accent transition-colors hover:bg-hover"
              data-share-from-full=""
            >
              <Trans text={"Share"} />
            </button>
          ) : (
            <span className="w-14" aria-hidden="true" />
          )}
        </div>

        <div className="flex flex-1 flex-col items-center overflow-y-auto px-6 pb-8 pt-2">
          <div className="relative w-full max-w-[280px]">
            {track.artworkUrl ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={track.artworkUrl}
                  alt=""
                  aria-hidden="true"
                  className={`absolute inset-0 h-full w-full scale-110 rounded-3xl object-cover opacity-50 ${playing ? "player-art-glow" : "blur-2xl"}`}
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={track.artworkUrl}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full scale-125 rounded-3xl object-cover opacity-20 blur-3xl"
                />
              </>
            ) : (
              <span className="absolute inset-0 rounded-3xl bg-gradient-to-br from-accent/25 to-[#a855f7]/15 opacity-60 blur-2xl" aria-hidden="true" />
            )}
            <Artwork
              track={track}
              size={260}
              className={`relative !h-[min(64vw,260px)] !w-[min(64vw,260px)] shadow-2xl sm:!h-[280px] sm:!w-[280px] ${playing ? "now-playing-ring" : "ring-1 ring-line/60"}`}
            />
            <span className="absolute start-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur-sm">
              {track.provider === "itunes" ? localizedUi("Preview") : track.provider === "archive" || track.provider === "jamendo" ? localizedUi("Full track") : localizedUi("File")}
            </span>
            {state.buffering && (
              <span className="absolute end-2 top-2 rounded-full bg-amber-500/90 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-sm">
                <Trans text={"Buffering…"} />
              </span>
            )}
            {state.resolvedQuality && track.provider === "matchat" && (
              <span className="absolute end-2 bottom-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
                {qualityLabel(state.resolvedQuality)}
                {state.bufferedAheadSec > 1 ? ` · ${Math.round(state.bufferedAheadSec)}s ahead` : ""}
              </span>
            )}
          </div>

          <div className="mt-6 w-full text-center">
            <h2 className="truncate text-xl font-bold text-ink">{track.title}</h2>
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("matchat:open-artist", {
                    detail: { artist: track.artist },
                  })
                );
              }}
              className="mt-1 max-w-full truncate text-[15px] font-medium text-mist underline-offset-4 hover:text-accent hover:underline"
            >
              {track.artist}
            </button>
            {track.album ? <p className="mt-0.5 truncate text-[13px] text-fog">{track.album}</p> : null}
          </div>

          <div className="mt-3 w-full">
            <LiveAudioVisualizer bars={26} heightClass="h-11" />
          </div>

          <PlayerScrubber positionMs={positionMs} durationMs={dur} bufferedAheadSec={state.bufferedAheadSec} playing={state.status === "playing"} />
          {state.buffering && <p className="mt-1 text-center text-[10px] text-amber-500">Buffering further ahead so playback never stops…</p>}

          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={() => setShowLyrics((v) => !v)} aria-expanded={showLyrics} className="rounded-full border border-line px-4 py-1.5 text-xs font-semibold text-ink hover:bg-hover" data-toggle-lyrics="">{t(showLyrics ? "Hide lyrics" : "Show lyrics")}</button>
            <button
              type="button"
              onClick={() => {
                const nextKaraoke = !dsp.karaokeMode;
                setKaraokeMode(nextKaraoke);
                if (nextKaraoke) setShowLyrics(true);
              }}
              data-toggle-karaoke=""
              className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                dsp.karaokeMode
                  ? "border-fuchsia-400 bg-fuchsia-500/25 text-fuchsia-200 shadow"
                  : "border-line text-mist hover:bg-hover hover:text-ink"
              }`}
            >
              🎤 {dsp.karaokeMode ? t("Karaoke ON") : t("Karaoke")}
            </button>
          </div>
          {showLyrics && <Lyrics key={`${track.provider}:${track.trackId}`} track={track} playing={state.status === "playing"} positionMs={positionMs} />}

          <div className="mt-4 flex items-center justify-center gap-3 sm:gap-4">
            <button
              type="button"
              onClick={() => toggleShuffle()}
              aria-label={state.shuffle ? localizedUi("Shuffle: on") : localizedUi("Shuffle: off")}
              aria-pressed={state.shuffle}
              title={state.shuffle ? localizedUi("Shuffle on") : localizedUi("Shuffle off")}
              className={`transport-btn mc-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${state.shuffle ? "text-accent" : "text-fog"}`}
            >
              <ShuffleGlyph />
            </button>            <button
              type="button"
              onPointerDown={() => unlockAudio()}
              onClick={() => void prev()}
              aria-label={t("Previous")}
              disabled={state.queueLength <= 1 && positionMs < 3000}
              className="transport-btn mc-press flex h-11 w-11 items-center justify-center rounded-full text-ink disabled:opacity-30"
            >
              <PrevGlyph />
            </button>
            <button
              type="button"
              onPointerDown={() => unlockAudio()}
              onClick={() => {
                if (playing) pause();
                else void resume();
              }}
              aria-label={t(playing ? "Pause" : "Play")}
              className={`flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-strong text-white shadow-lg transition-all hover:scale-105 active:scale-95 touch-manipulation ${playing ? "glow-accent-lg" : ""}`}
            >
              {state.status === "loading" ? <SpinnerGlyph large /> : playing ? <PauseGlyph large /> : <PlayGlyph large />}
            </button>
            <button
              type="button"
              onPointerDown={() => unlockAudio()}
              onClick={() => void next()}
              aria-label={t("Next")}
              disabled={
                state.queueLength <= 1 ||
                (state.repeat === "off" && !state.shuffle && state.queueIndex >= 0 && state.queueIndex >= state.queueLength - 1)
              }
              className="transport-btn mc-press flex h-11 w-11 items-center justify-center rounded-full text-ink disabled:opacity-30"
            >
              <NextGlyph />
            </button>
            <button
              type="button"
              onClick={() => cycleRepeat()}
              aria-label={`Repeat: ${state.repeat === "off" ? "off" : state.repeat === "all" ? "all" : "this track"}`}
              title={state.repeat === "off" ? localizedUi("Repeat off") : state.repeat === "all" ? localizedUi("Repeat all") : localizedUi("Repeat this track")}
              className={`transport-btn mc-press relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${state.repeat === "off" ? "text-fog" : "text-accent"}`}
            >
              <RepeatGlyph />
              {state.repeat === "one" && <span className="absolute bottom-0.5 end-1 text-[9px] font-bold leading-none">1</span>}
            </button>
          </div>

          <div className="mt-4 flex w-full items-center gap-2.5" data-volume-row="">
            <button
              type="button"
              onClick={() => toggleMute()}
              aria-label={state.volume === 0 ? "Unmute" : "Mute"}
              aria-pressed={state.volume === 0}
              title={state.volume === 0 ? "Unmute" : "Mute"}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
            >
              {state.volume === 0 ? <MutedGlyph /> : <VolumeGlyph />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={state.volume}
              aria-label={translateStaticLabel("Volume")}
              onPointerDown={() => unlockAudio()}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="player-seek h-1.5 w-full cursor-pointer appearance-none rounded-full touch-manipulation"
              style={{
                background: `linear-gradient(to right, var(--color-accent, #10B981) 0%, color-mix(in srgb, var(--color-accent) 70%, #a855f7) ${state.volume * 100}%, var(--color-inset, #2a2f3a) ${state.volume * 100}%)`,
              }}
            />
            <span className="w-9 shrink-0 text-end text-[11px] tabular-nums text-fog">
              {Math.round(state.volume * 100)}%
            </span>
          </div>

          <div className="mt-4 flex w-full flex-col items-center gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowQuality((v) => !v)}
                className="rounded-full border border-line px-3 py-1.5 text-[11px] font-semibold text-mist hover:bg-hover hover:text-ink"
              >
                <Trans text={"Quality:"} /> {qualityLabel(state.quality)} {state.quality === "auto" ? `→ ${qualityLabel(state.resolvedQuality)}` : ""} {showQuality ? "▲" : "▼"}
              </button>
              <span className="text-[10px] text-fog">{state.bufferedAheadSec > 0 ? `${Math.round(state.bufferedAheadSec)}s buffered` : ""}</span>
            </div>
            {showQuality && (
              <div className="w-full rounded-xl border border-line/60 bg-panel/80 p-2">
                <p className="mb-1.5 text-[11px] font-semibold text-mist">Adaptive quality — 320→120 kbps on bad network</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {qualityOptions().map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setQuality(opt.value as AudioQuality);
                        setShowQuality(false);
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-start transition-colors ${state.quality === opt.value ? "border-accent bg-accent/10 text-accent" : "border-line bg-inset text-mist hover:bg-hover hover:text-ink"}`}
                    >
                      <span className="block text-[12px] font-bold">{opt.label}</span>
                      <span className="block text-[10px]">{opt.desc}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[10px] text-fog">Auto switches down when stalls detected, preloads next track, buffers 45s ahead.</p>
              </div>
            )}
          </div>

          <div className="mt-3 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void toggleSave(track, saved)}
              aria-label={saved ? localizedUi("Remove from library") : localizedUi("Save to library")}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-semibold transition-colors ${saved ? "border-accent/40 bg-accent/10 text-accent" : "border-line text-ink hover:bg-hover"}`}
              data-save-from-full=""
            >
              {t(saved ? "Saved" : "Save")}
            </button>
            <button
              type="button"
              onClick={() => {
                stop();
                onClose();
              }}
              aria-label={t("Stop")}
              className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
              data-stop-from-full=""
            >
              <Trans text={"Stop"} />
            </button>
          </div>
          <p className="mt-2 text-center text-[10px] text-fog"><PersianText text={"Space pause · ←/→ seek 10s · Esc close"} /></p>

          {state.error ? <p className="mt-4 text-center text-[12px] font-semibold text-danger">{state.error}</p> : null}

          <p className="mt-6 max-w-sm text-center text-[11px] leading-snug text-fog">
            {kindLabel}
            {track.provider !== "matchat" ? <> {" · "} Streamed from the provider — MatChat never rehosts the audio.</> : null}
          </p>
          <p className="mt-2 max-w-sm text-center text-[10px] leading-snug text-fog/80">
            Buffering 45s ahead · next-track prefetch · adaptive 320→120 kbps. Background playback works best from installed app.
          </p>

          <div className="mt-5 flex w-full flex-wrap items-center justify-center gap-2">
            {onOpenQueue ? (
              <button
                type="button"
                onClick={onOpenQueue}
                className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
                data-open-queue=""
              >
                {t("Queue")}{state.queueLength > 0 ? ` · ${state.queueLength}` : ""}
              </button>
            ) : null}
            {onShare ? (
              <button
                type="button"
                onClick={() => onShare(track)}
                className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
              >
                <Trans text={"Share to chat"} />
              </button>
            ) : null}
            {onInvite && (track.provider !== "matchat" || track.sourceUrl?.startsWith("/api/music/files/") || track.sourceUrl?.startsWith("/demo-audio/")) ? (
              <button
                type="button"
                onClick={() => onInvite(track)}
                className="rounded-full border border-accent/40 bg-accent/10 px-3 py-1.5 text-[12px] font-semibold text-accent hover:bg-accent/15"
                data-listen-invite=""
              >
                <Trans text={"Invite to listen"} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent("matchat:open-audio-studio"));
              }}
              className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
            >
              {t("Audio FX & EQ")}
            </button>
            <button
              type="button"
              onClick={() => {
                void startSmartRadio({
                  artist: track.artist,
                  seedTrack: track,
                }).then((ok) => {
                  if (ok) toast.success(`${track.title} Radio started`);
                  else toast.error(t("No radio tracks available"));
                });
              }}
              className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
            >
              {t("Track Radio")}
            </button>
            {track.provider === "matchat" ? (
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("matchat:add-to-playlist", {
                      detail: { songId: track.trackId, songTitle: track.title },
                    })
                  );
                }}
                className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
              >
                + {t("Playlist")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await fetch("/api/me", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      anthemTrack: { provider: track.provider, trackId: track.trackId },
                    }),
                  });
                  if (!res.ok) throw new Error("Failed");
                  void qc.invalidateQueries({ queryKey: ["me"] });
                  toast.success(t("Pinned as your Profile Anthem"));
                } catch {
                  toast.error(t("Could not set Profile Anthem"));
                }
              }}
              className="rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-hover"
            >
              {t("Set as Anthem")}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (isTrackCachedOffline(track)) {
                  await removeTrackOffline(track);
                  toast(t("Removed offline download"));
                } else {
                  const ok = await cacheTrackOffline(track);
                  if (ok) toast.success(t("Saved for offline playback"));
                  else toast.error(t("Could not cache this stream offline"));
                }
              }}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-semibold transition ${
                isTrackCachedOffline(track)
                  ? "border-accent/40 bg-accent/10 text-accent"
                  : "border-line text-ink hover:bg-hover"
              }`}
            >
              {isTrackCachedOffline(track) ? t("Offline ✓") : t("Download Offline")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PlayGlyph({ large }: { large?: boolean }) {
  const s = large ? 28 : 16;
  return (
    <svg className="rtl-mirror" width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}
function PauseGlyph({ large }: { large?: boolean }) {
  const s = large ? 28 : 16;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
    </svg>
  );
}
function SpinnerGlyph({ large }: { large?: boolean }) {
  const s = large ? 28 : 16;
  return (
    <svg className="animate-spin" width={s} height={s} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
function PrevGlyph() {
  return (
    <svg className="rtl-mirror" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 6h2v12H6V6zm3.5 6 8.5 6V6l-8.5 6z" />
    </svg>
  );
}
function NextGlyph() {
  return (
    <svg className="rtl-mirror" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16 6h2v12h-2V6zM5 18l8.5-6L5 6v12z" />
    </svg>
  );
}
function ShuffleGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3h5v5" />
      <path d="M4 20 21 3" />
      <path d="M21 16v5h-5" />
      <path d="m15 15 6 6" />
      <path d="M4 4l5 5" />
    </svg>
  );
}
function RepeatGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  );
}
function VolumeGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}
function MutedGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      <path d="M22 9l-6 6M16 9l6 6" />
    </svg>
  );
}
