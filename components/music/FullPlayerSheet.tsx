"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText } from "@/lib/i18n";
import { Trans, useT } from "@/lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "@/components/use-dialog-focus";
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
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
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
import { inferSongMeta } from "@/lib/music/song-track";
import {
  CheckMarkIcon,
  DownloadCloudIcon,
  HeadphonesPartyIcon,
  LyricsQuoteIcon,
  MicVocalIcon,
  PipWindowIcon,
  QueueListIcon,
  RadioWaveIcon,
  SlidersFxIcon,
  SparklePrismIcon,
  StaticArtworkIcon,
  VinylDiscIcon,
} from "@/components/ui/AppIcons";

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
  const [moreOpen, setMoreOpen] = useState(false);
  const [showQuality, setShowQuality] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [motionCover, setMotionCover] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<number | null | undefined>(undefined);
  const dsp = useDspState();
  const qc = useQueryClient();
  useOfflineTracks();
  const prefetched = useRef("");
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const dialogEl = useRef<HTMLDivElement | null>(null);
  useDialogFocus(open, dialogEl);

  const dspActive =
    dsp.eqPreset !== "flat" ||
    dsp.vibe !== "normal" ||
    dsp.karaokeMode ||
    dsp.djAutomix ||
    Math.abs(dsp.customSpeed - 1) > 0.01 ||
    dsp.pitchSemitones !== 0;

  const openPipMiniPlayer = async () => {
    const cur = state.current;
    if (!cur || typeof window === "undefined") return;

    const docPip = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (docPip) {
      try {
        const pipWin = await docPip.requestWindow({ width: 320, height: 170 });
        const doc = pipWin.document;
        doc.head.innerHTML = `<style>
          body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:linear-gradient(145deg,#0f1117,#181c28);color:#fff;display:flex;flex-direction:column;justify-content:space-between;height:100vh;height:100dvh;padding:14px;box-sizing:border-box}
          .row{display:flex;align-items:center;gap:12px}
          img{width:54px;height:54px;border-radius:14px;object-fit:cover;background:#222;box-shadow:0 8px 20px rgba(0,0,0,.4)}
          .meta{min-width:0;flex:1}
          .title{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .artist{font-size:12px;color:#9ca3af;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
          .controls{display:flex;justify-content:center;align-items:center;gap:10px}
          button{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);color:#fff;border-radius:999px;padding:7px 15px;font-weight:600;cursor:pointer;font-size:12px}
          button.primary{background:#10b981;border-color:#10b981;color:#fff;padding:8px 20px}
        </style>`;
        const root = doc.createElement("div");
        doc.body.appendChild(root);

        const renderPip = () => {
          if (pipWin.closed) return;
          root.innerHTML = "";
          const top = doc.createElement("div");
          top.className = "row";
          if (cur.artworkUrl) {
            const img = doc.createElement("img");
            img.src = cur.artworkUrl;
            top.appendChild(img);
          }
          const metaDiv = doc.createElement("div");
          metaDiv.className = "meta";
          const tEl = doc.createElement("div");
          tEl.className = "title";
          tEl.textContent = cur.title;
          const aEl = doc.createElement("div");
          aEl.className = "artist";
          aEl.textContent = cur.artist;
          metaDiv.appendChild(tEl);
          metaDiv.appendChild(aEl);
          top.appendChild(metaDiv);

          const ctrls = doc.createElement("div");
          ctrls.className = "controls";
          const prevB = doc.createElement("button");
          prevB.textContent = "Prev";
          prevB.onclick = () => void prev();
          const playB = doc.createElement("button");
          playB.className = "primary";
          playB.textContent = "Play / Pause";
          playB.onclick = () => {
            if (state.status === "playing") pause();
            else void resume();
          };
          const nextB = doc.createElement("button");
          nextB.textContent = "Next";
          nextB.onclick = () => void next();

          ctrls.appendChild(prevB);
          ctrls.appendChild(playB);
          ctrls.appendChild(nextB);
          root.appendChild(top);
          root.appendChild(ctrls);
        };
        renderPip();
        toastOk("Floating PiP Mini Player opened");
        return;
      } catch {
        // Fall through to Canvas Video PiP
      }
    }

    try {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 400;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const grad = ctx.createLinearGradient(0, 0, 400, 400);
        grad.addColorStop(0, "#0f172a");
        grad.addColorStop(1, "#1e1b4b");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 400, 400);
        ctx.fillStyle = "#10b981";
        ctx.font = "bold 18px system-ui, sans-serif";
        ctx.fillText("MatChat Now Playing", 28, 60);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 26px system-ui, sans-serif";
        ctx.fillText(cur.title.slice(0, 22), 28, 200);
        ctx.fillStyle = "#9ca3af";
        ctx.font = "20px system-ui, sans-serif";
        ctx.fillText(cur.artist.slice(0, 26), 28, 236);
      }
      if (!pipVideoRef.current) {
        const v = document.createElement("video");
        v.muted = true;
        v.playsInline = true;
        pipVideoRef.current = v;
      }
      const stream = canvas.captureStream(5);
      pipVideoRef.current.srcObject = stream;
      await pipVideoRef.current.play();
      await pipVideoRef.current.requestPictureInPicture();
      toastOk("Floating PiP Mini Player opened");
    } catch {
      toastBad("Picture-in-Picture is not supported in this browser");
    }
  };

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
  const sm = inferSongMeta({
    id: track.trackId,
    title: track.title,
    durationMs: dur || 150_000,
    bpm: track.bpm,
    musicalKey: track.musicalKey,
    mood: track.mood,
  });

  const canInvite =
    !!onInvite &&
    (track.provider !== "matchat" ||
      track.sourceUrl?.startsWith("/api/music/files/") ||
      track.sourceUrl?.startsWith("/demo-audio/"));

  const sourceBadge =
    track.provider === "itunes"
      ? localizedUi("Preview")
      : state.resolvedQuality && track.provider === "matchat"
        ? qualityLabel(state.resolvedQuality)
        : track.provider === "archive"
          ? "Archive"
          : track.provider === "jamendo"
            ? "Jamendo"
            : localizedUi("Lossless / Studio");

  return (
    <div className="music-root fixed inset-0 z-[60]" data-full-player="" role="presentation">
      <div
        className="mc-backdrop fade-in absolute inset-0 bg-black/65"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClose();
          }
        }}
        role="presentation"
      />

      <div
        ref={dialogEl}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("Now playing")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92dvh] w-full max-w-[448px] flex-col overflow-hidden rounded-t-[32px] border border-white/12 bg-player-bg shadow-[0_32px_90px_rgba(0,0,0,0.75)] sm:bottom-auto sm:top-1/2 sm:max-h-[min(790px,91dvh)] sm:-translate-y-1/2 sm:rounded-[32px]"
        style={{ animation: "playerSheetIn 0.28s cubic-bezier(0.22,1,0.36,1)" }}
      >
        <BassShaderCanvas className="pointer-events-none absolute inset-0 h-full w-full opacity-70" />
        <style>{`@keyframes playerSheetIn{from{transform:translateY(32px);opacity:0}to{transform:translateY(0);opacity:1}}@media(min-width:640px){@keyframes playerSheetIn{from{transform:translateY(calc(-50% + 20px));opacity:0}to{transform:translateY(-50%);opacity:1}}}`}</style>

        {state.error ? (
          <div role="alert" className="relative z-10 mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl border border-danger/40 bg-panel px-3 py-2 text-xs text-danger">
            <span>{state.error}</span>
            <button type="button" onClick={() => void resume()} className="min-h-9 shrink-0 rounded-lg bg-panel-2 px-3 font-semibold text-ink">{t("Retry")}</button>
          </div>
        ) : null}

        {/* Mobile Grabber */}
        <div className="relative z-10 flex justify-center pt-2.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-9 rounded-full bg-white/20" />
        </div>

        {/* Sleek Top Header */}
        <div className="relative z-10 flex items-center justify-between px-4 pb-2 pt-2.5 sm:px-5 sm:pt-4">
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            title={t("Close")}
            className="mc-press flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/6 text-mist transition hover:bg-white/12 hover:text-ink"
          >
            <ChevronDownHeaderGlyph />
          </button>

          <div className="flex flex-col items-center">
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-fog">
              {t("Now playing")}
            </span>
            <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-white/6 px-2 py-0.5 text-[10px] font-semibold text-mist">
              {state.buffering ? <Trans text={"Buffering…"} /> : sourceBadge}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {onShare ? (
              <button
                type="button"
                onClick={() => onShare(track)}
                aria-label={`Share ${track.title}`}
                title={t("Share to chat")}
                className="mc-press flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/6 text-mist transition hover:bg-white/12 hover:text-ink"
                data-share-from-full=""
              >
                <ShareHeaderGlyph />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              aria-label={t("More options")}
              title={t("More options")}
              className={`mc-press flex h-9 w-9 items-center justify-center rounded-full border transition ${
                moreOpen
                  ? "border-accent/50 bg-accent/18 text-accent"
                  : "border-white/10 bg-white/6 text-mist hover:bg-white/12 hover:text-ink"
              }`}
            >
              <MoreDotsGlyph />
            </button>
          </div>
        </div>

        {/* Scrollable Stage Body */}
        <div className="relative z-10 flex flex-1 flex-col items-center overflow-y-auto px-5 pb-6 pt-1 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {/* Hero Artwork Stage with Apple Music Spring Scale */}
          {!showLyrics && <div className="relative mt-1 flex w-full justify-center">
            <div
              className={`relative transition-transform duration-300 ease-out ${
                playing ? "scale-100" : "scale-[0.94] opacity-90"
              }`}
            >
              {motionCover && track.canvasUrl ? (
                <video
                  src={track.canvasUrl}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="h-[min(64vw,268px)] w-[min(64vw,268px)] rounded-[26px] object-cover shadow-[0_24px_60px_rgba(0,0,0,0.6)] ring-1 ring-white/15 sm:h-[276px] sm:w-[276px]"
                />
              ) : motionCover && playing ? (
                <div className="relative flex h-[min(64vw,268px)] w-[min(64vw,268px)] items-center justify-center overflow-hidden rounded-[26px] bg-player-card shadow-[0_24px_60px_rgba(0,0,0,0.65)] ring-1 ring-white/12 sm:h-[276px] sm:w-[276px]">
                  <div
                    className="mc-deco-spin relative flex h-[86%] w-[86%] items-center justify-center rounded-full shadow-2xl"
                    style={{
                      background:
                        "conic-gradient(from 0deg, #151821, #272c3d 45deg, #12151e 95deg, #151821 180deg, #272c3d 225deg, #12151e 280deg, #151821 360deg)",
                    }}
                  >
                    <div className="pointer-events-none absolute inset-2 rounded-full border border-white/8" />
                    <div className="pointer-events-none absolute inset-6 rounded-full border border-white/6" />
                    <div className="h-[46%] w-[46%] overflow-hidden rounded-full ring-4 ring-black/80">
                      <Artwork track={track} size={130} className="!h-full !w-full !rounded-full" />
                    </div>
                    <span className="absolute h-3 w-3 rounded-full bg-player-card ring-2 ring-white/35" />
                  </div>
                </div>
              ) : (
                <Artwork
                  track={track}
                  size={268}
                  className={`!h-[min(64vw,268px)] !w-[min(64vw,268px)] !rounded-[26px] shadow-[0_24px_60px_rgba(0,0,0,0.58)] ring-1 ring-white/15 sm:!h-[276px] sm:!w-[276px]`}
                />
              )}

              {/* Subtle Glass Vinyl / Cover Mode Toggle */}
              <button
                type="button"
                onClick={() => setMotionCover((v) => !v)}
                title={motionCover ? "Switch to album cover" : "Switch to spinning vinyl"}
                className="mc-press absolute end-2.5 bottom-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 text-[10px] font-semibold text-white/90 transition hover:bg-black/80"
              >
                {motionCover ? <VinylDiscIcon size={12} className="text-accent" /> : <StaticArtworkIcon size={12} />}
                <span>{motionCover ? "Vinyl" : "Cover"}</span>
              </button>
            </div>
          </div>}

          {/* Expandable Lyrics Panel */}
          {showLyrics && (
            <div className="mt-3 w-full" data-lyrics-focus="">
              <Lyrics
                key={`${track.provider}:${track.trackId}`}
                track={track}
                playing={state.status === "playing"}
                positionMs={positionMs}
              />
            </div>
          )}

          {/* Track Identity + Heart & Studio Quick Triggers */}
          <div className="mt-5 flex w-full items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[18px] font-extrabold tracking-tight text-ink">
                {track.title}
              </h2>
              <div className="mt-0.5 flex items-center gap-1.5 truncate">
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent("matchat:open-artist", {
                        detail: { artist: track.artist },
                      })
                    );
                  }}
                  className="max-w-full truncate text-[14px] font-semibold text-mist transition-colors hover:text-accent"
                >
                  {track.artist}
                </button>
                {track.album ? (
                  <>
                    <span className="text-fog/50">·</span>
                    <span className="truncate text-[13px] text-fog">{track.album}</span>
                  </>
                ) : null}
              </div>

              {/* Subtle Musical Metadata Chips */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
                <span className="rounded-md border border-white/8 bg-white/5 px-2 py-0.5 text-mist tabular-nums">
                  {sm.bpm} BPM
                </span>
                <span className="rounded-md border border-white/8 bg-white/5 px-2 py-0.5 text-mist">
                  {sm.musicalKey}
                </span>
                <span className="rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 text-accent">
                  {sm.mood}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => void toggleSave(track, saved)}
                aria-label={saved ? localizedUi("Remove from library") : localizedUi("Save to library")}
                title={saved ? localizedUi("Saved") : localizedUi("Save")}
                data-save-from-full=""
                className={`mc-press flex h-10 w-10 items-center justify-center rounded-full border transition ${
                  saved
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-white/10 bg-white/5 text-mist hover:bg-white/10 hover:text-ink"
                }`}
              >
                <HeartSaveGlyph filled={saved} />
              </button>
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("matchat:open-audio-studio"));
                }}
                aria-label={t("Audio FX & EQ")}
                title={t("Audio FX & EQ")}
                className={`mc-press flex h-10 w-10 items-center justify-center rounded-full border transition ${
                  dspActive
                    ? "border-fuchsia-400/50 bg-fuchsia-500/18 text-fuchsia-300"
                    : "border-white/10 bg-white/5 text-mist hover:bg-white/10 hover:text-ink"
                }`}
              >
                <SlidersFxIcon size={17} />
              </button>
            </div>
          </div>

          {/* Slim Spectrum Strip */}
          <div className="mt-3 w-full opacity-90">
            <LiveAudioVisualizer bars={30} heightClass="h-8" />
          </div>

          {/* Sculpted Waveform Scrubber */}
          <PlayerScrubber
            positionMs={positionMs}
            durationMs={dur}
            bufferedAheadSec={state.bufferedAheadSec}
            playing={state.status === "playing"}
            track={track}
          />

          {state.error ? (
            <p className="mt-2 rounded-xl border border-danger/30 bg-danger/10 px-3 py-1.5 text-center text-[12px] font-semibold text-danger">
              {state.error}
            </p>
          ) : null}

          {/* Tactile Transport Deck */}
          <div className="mt-3 flex w-full items-center justify-between px-2 sm:px-4">
            <button
              type="button"
              onClick={() => toggleShuffle()}
              aria-label={state.shuffle ? localizedUi("Shuffle: on") : localizedUi("Shuffle: off")}
              aria-pressed={state.shuffle}
              title={state.shuffle ? localizedUi("Shuffle on") : localizedUi("Shuffle off")}
              className={`mc-press relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
                state.shuffle ? "bg-accent/12 text-accent" : "text-fog hover:bg-white/6 hover:text-ink"
              }`}
            >
              <ShuffleGlyph />
              {state.shuffle && (
                <span className="abs-center-x absolute bottom-1 h-1 w-1 rounded-full bg-accent" />
              )}
            </button>

            <button
              type="button"
              onPointerDown={() => unlockAudio()}
              onClick={() => void prev()}
              aria-label={t("Previous")}
              disabled={state.queueLength <= 1 && positionMs < 3000}
              className="mc-press flex h-12 w-12 items-center justify-center rounded-full text-ink transition hover:bg-white/8 disabled:opacity-30"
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
              className={`flex h-[68px] w-[68px] items-center justify-center rounded-full bg-gradient-to-br from-accent via-emerald-500 to-accent-strong text-white ring-1 ring-white/25 transition-colors duration-200 hover:scale-105 active:scale-95 touch-manipulation ${
                playing ? "shadow-md" : "shadow-xl"
              }`}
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
              className="mc-press flex h-12 w-12 items-center justify-center rounded-full text-ink transition hover:bg-white/8 disabled:opacity-30"
            >
              <NextGlyph />
            </button>

            <button
              type="button"
              onClick={() => cycleRepeat()}
              aria-label={`Repeat: ${state.repeat === "off" ? "off" : state.repeat === "all" ? "all" : "this track"}`}
              title={state.repeat === "off" ? localizedUi("Repeat off") : state.repeat === "all" ? localizedUi("Repeat all") : localizedUi("Repeat this track")}
              className={`mc-press relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
                state.repeat === "off" ? "text-fog hover:bg-white/6 hover:text-ink" : "bg-accent/12 text-accent"
              }`}
            >
              <RepeatGlyph />
              {state.repeat === "one" ? (
                <span className="absolute bottom-1 end-1.5 text-[9px] font-extrabold leading-none">1</span>
              ) : state.repeat === "all" ? (
                <span className="abs-center-x absolute bottom-1 h-1 w-1 rounded-full bg-accent" />
              ) : null}
            </button>
          </div>

          {/* Sleek Volume + Clean Stop Button Row */}
          <div className="mt-4 flex w-full items-center gap-2.5 px-1" data-volume-row="">
            <button
              type="button"
              onClick={() => toggleMute()}
              aria-label={state.volume === 0 ? "Unmute" : "Mute"}
              aria-pressed={state.volume === 0}
              title={state.volume === 0 ? "Unmute" : "Mute"}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-white/8 hover:text-ink"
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
              className="player-seek h-1.5 flex-1 cursor-pointer appearance-none rounded-full touch-manipulation"
              style={{
                background: `linear-gradient(to right, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0.85) ${state.volume * 100}%, rgba(255,255,255,0.14) ${state.volume * 100}%)`,
              }}
            />
            <span className="w-8 shrink-0 text-end text-[10px] font-medium tabular-nums text-fog">
              {Math.round(state.volume * 100)}%
            </span>
            <button
              type="button"
              onClick={() => {
                stop();
                onClose();
              }}
              aria-label={t("Stop")}
              title={t("Stop playback")}
              data-stop-from-full=""
              className="mc-press flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/8 bg-white/4 text-fog transition hover:border-danger/40 hover:bg-danger/12 hover:text-danger"
            >
              <StopSquareGlyph />
            </button>
          </div>

          {/* 4-Slot Frosted Bottom Mode Dock */}
          <div className="mt-4 grid w-full grid-cols-4 gap-1.5 rounded-2xl border border-white/10 bg-white/[0.04] p-1.5">
            <button
              type="button"
              onClick={() => setShowLyrics((v) => !v)}
              aria-label={t(showLyrics ? "Hide lyrics" : "Show lyrics")}
              aria-expanded={showLyrics}
              data-toggle-lyrics=""
              className={`mc-press flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-semibold transition ${
                showLyrics
                  ? "bg-accent/18 text-accent shadow-sm ring-1 ring-accent/35"
                  : "text-mist hover:bg-white/6 hover:text-ink"
              }`}
            >
              <LyricsQuoteIcon size={16} />
              <span>{t("Lyrics")}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const nextKaraoke = !dsp.karaokeMode;
                setKaraokeMode(nextKaraoke);
                if (nextKaraoke) setShowLyrics(true);
              }}
              data-toggle-karaoke=""
              className={`mc-press flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-semibold transition ${
                dsp.karaokeMode
                  ? "bg-fuchsia-500/20 text-fuchsia-300 shadow-sm ring-1 ring-fuchsia-400/40"
                  : "text-mist hover:bg-white/6 hover:text-ink"
              }`}
            >
              <MicVocalIcon size={16} />
              <span>{t("Karaoke")}</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenQueue?.()}
              disabled={!onOpenQueue}
              data-open-queue=""
              className="mc-press relative flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-semibold text-mist transition hover:bg-white/6 hover:text-ink disabled:opacity-40"
            >
              <span className="relative inline-flex">
                <QueueListIcon size={16} />
                {state.queueLength > 0 && (
                  <span className=" -top-1.5 -end-3 absolute rounded-full bg-accent/25 px-1 text-[9px] font-bold tabular-nums text-accent">
                    {state.queueLength}
                  </span>
                )}
              </span>
              <span>{t("Queue")}</span>
            </button>

            {canInvite ? (
              <button
                type="button"
                onClick={() => onInvite?.(track)}
                aria-label={localizedUi("Invite to listen")}
                data-listen-invite=""
                className="mc-press flex flex-col items-center justify-center gap-1 rounded-xl bg-accent/10 py-2 text-[11px] font-semibold text-accent transition hover:bg-accent/18"
              >
                <HeadphonesPartyIcon size={16} />
                <span><Trans text={"Party"} /></span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className={`mc-press flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-semibold transition ${
                  moreOpen ? "bg-white/12 text-ink" : "text-mist hover:bg-white/6 hover:text-ink"
                }`}
              >
                <MoreDotsGlyph />
                <span>{t("Studio")}</span>
              </button>
            )}
          </div>

          {/* Clean Bento More Actions Drawer (Replaces the old 14-button pill soup) */}
          {moreOpen && (
            <div className="mt-3 w-full rounded-2xl border border-white/10 bg-white/[0.04] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-fog">
                  {t("Track & Studio Actions")}
                </span>
                <button
                  type="button"
                  onClick={() => setShowQuality((v) => !v)}
                  className="rounded-lg border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-mist hover:text-ink"
                >
                  <Trans text={"Quality:"} /> {qualityLabel(state.quality)}
                </button>
              </div>

              {showQuality && (
                <div className="mb-2.5 grid grid-cols-2 gap-1.5 rounded-xl border border-white/8 bg-black/30 p-2">
                  {qualityOptions().map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setQuality(opt.value as AudioQuality);
                        setShowQuality(false);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-start transition ${
                        state.quality === opt.value
                          ? "border-accent/60 bg-accent/15 text-accent"
                          : "border-white/8 bg-white/4 text-mist hover:text-ink"
                      }`}
                    >
                      <span className="block text-[11px] font-bold">{opt.label}</span>
                      <span className="block text-[10px] opacity-80">{opt.desc}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent("matchat:open-audio-studio"));
                  }}
                  className="mc-press flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-2 text-start text-xs font-semibold text-ink transition hover:bg-white/10"
                >
                  <SlidersFxIcon size={15} className="shrink-0 text-fuchsia-300" />
                  <span className="truncate">{t("Audio FX & EQ")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void startSmartRadio({
                      artist: track.artist,
                      seedTrack: track,
                    }).then((ok) => {
                      if (ok) toastOk(`${track.title} Radio started`);
                      else toastBad("No radio tracks available");
                    });
                  }}
                  className="mc-press flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-2 text-start text-xs font-semibold text-ink transition hover:bg-white/10"
                >
                  <RadioWaveIcon size={15} className="shrink-0 text-emerald-300" />
                  <span className="truncate">{t("Track Radio")}</span>
                </button>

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
                      toastOk("Pinned as your Profile Anthem");
                    } catch {
                      toastBad("Could not set Profile Anthem");
                    }
                  }}
                  className="mc-press flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-2 text-start text-xs font-semibold text-ink transition hover:bg-white/10"
                >
                  <SparklePrismIcon size={15} className="shrink-0 text-amber-300" />
                  <span className="truncate">{t("Set as Anthem")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void openPipMiniPlayer()}
                  className="mc-press flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-2 text-start text-xs font-semibold text-ink transition hover:bg-white/10"
                >
                  <PipWindowIcon size={15} className="shrink-0 text-sky-300" />
                  <span className="truncate">{t("PiP Mini Player")}</span>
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
                    className="mc-press flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-2 text-start text-xs font-semibold text-ink transition hover:bg-white/10"
                  >
                    <PlusSmallGlyph />
                    <span className="truncate">{t("Add to Playlist")}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={offlineProgress !== undefined}
                  onClick={async () => {
                    if (offlineProgress !== undefined) return;
                    if (isTrackCachedOffline(track)) {
                      await removeTrackOffline(track);
                      toastInfo("Removed offline download");
                    } else {
                      setOfflineProgress(null);
                      try {
                        const ok = await cacheTrackOffline(track, setOfflineProgress);
                        if (ok) toastOk("Saved for offline playback");
                        else toastBad("Could not cache this stream offline");
                      } finally { setOfflineProgress(undefined); }
                    }
                  }}
                  className={`mc-press flex items-center gap-2 rounded-xl border px-3 py-2 text-start text-xs font-semibold transition ${
                    isTrackCachedOffline(track)
                      ? "border-accent/40 bg-accent/12 text-accent"
                      : "border-white/8 bg-white/4 text-ink hover:bg-white/10"
                  }`}
                >
                  {isTrackCachedOffline(track) ? (
                    <CheckMarkIcon size={14} className="shrink-0 text-accent" />
                  ) : (
                    <DownloadCloudIcon size={15} className="shrink-0 text-mist" />
                  )}
                  <span className="truncate">
                    {offlineProgress !== undefined ? (offlineProgress === null ? t("Downloading…") : `${t("Downloading…")} ${Math.round(offlineProgress * 100)}%`) : isTrackCachedOffline(track) ? t("Cached Offline") : t("Offline Cache")}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ChevronDownHeaderGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function ShareHeaderGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
      <path d="m16 6-4-4-4 4M12 2v13" />
    </svg>
  );
}

function MoreDotsGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

function HeartSaveGlyph({ filled }: { filled: boolean }) {
  return filled ? (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  ) : (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  );
}

function StopSquareGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="3" />
    </svg>
  );
}

function PlusSmallGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function PlayGlyph({ large }: { large?: boolean }) {
  const s = large ? 28 : 16;
  return (
    <svg className="rtl-mirror translate-x-[1px]" width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7.5 5.4c0-1.1 1.2-1.8 2.2-1.2l10.2 6.6c.9.6.9 1.9 0 2.4L9.7 19.8c-1 .6-2.2-.1-2.2-1.2V5.4Z" />
    </svg>
  );
}

function PauseGlyph({ large }: { large?: boolean }) {
  const s = large ? 28 : 16;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="4.5" width="4.5" height="15" rx="2" />
      <rect x="13.5" y="4.5" width="4.5" height="15" rx="2" />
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
      <rect x="5" y="5.5" width="2.5" height="13" rx="1.2" />
      <path d="M18.4 6.2c.9-.6 2.1 0 2.1 1.1v9.4c0 1.1-1.2 1.7-2.1 1.1l-7.2-4.7a1.3 1.3 0 0 1 0-2.2l7.2-4.7Z" />
    </svg>
  );
}

function NextGlyph() {
  return (
    <svg className="rtl-mirror" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="16.5" y="5.5" width="2.5" height="13" rx="1.2" />
      <path d="M5.6 6.2c-.9-.6-2.1 0-2.1 1.1v9.4c0 1.1 1.2 1.7 2.1 1.1l7.2-4.7a1.3 1.3 0 0 0 0-2.2L5.6 6.2Z" />
    </svg>
  );
}

function ShuffleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  );
}

function VolumeGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}

function MutedGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      <path d="M22 9l-6 6M16 9l6 6" />
    </svg>
  );
}
