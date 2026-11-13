"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useRef, useState } from "react";
import {
  pause,
  resume,
  next,
  prev,
  stop,
  seek,
  unlockAudio,
  usePlayerPosition,
  usePlayerState,
  acceptResume,
  dismissResume,
  qualityLabel,
  setVolume,
  toggleMute,
  toggleShuffle,
  type MusicTrack,
} from "@/lib/player";
import { useIsTrackSaved, useToggleSave } from "@/lib/music/client";
import { formatDuration } from "@/components/chat/uploads";

/**
 * The global player bar — one full-width strip in the Spotify-player language:
 * artwork + title/artist + heart on the left, times + scrub in the middle,
 * shuffle / prev / play / next + volume on the right.
 *
 * It is deliberately GLOBAL: music must keep playing — and stay controllable —
 * in chat and games, not just the Music section. It docks under whichever
 * surface's top bar is showing (the bottom edge belongs to the composer and
 * keyboard), and it adapts to what is underneath:
 *   • over the Music section (inMusicSection) it wears that section's
 *     always-dark skin, with the track's artwork glowing behind it, so the
 *     section feels like its own place;
 *   • over chat/games it follows the app's own theme — same layout and
 *     controls, native colours.
 *
 * Zones wrap on narrow phones — the strip measures itself and publishes its
 * real height as --mc-mini-player-h, so whatever it grows to, the content
 * clears it.
 */
export function MiniPlayerBar({
  inMusicSection = false,
  onOpenFull,
  onShare,
  onOpenQueue,
}: {
  /**
   * The bar is global — it shows in chat and games as well as the Music
   * section. Over the Music section it wears that section's always-dark
   * skin; anywhere else it follows the app's own theme.
   */
  inMusicSection?: boolean;
  onOpenFull: () => void;
  onShare?: (track: MusicTrack) => void;
  onOpenQueue?: () => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const skin = inMusicSection ? "music-root " : "";
  const state = usePlayerState();
  const { positionMs, durationMs } = usePlayerPosition();
  const barRef = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);
  const savedQ = useIsTrackSaved(state.current);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;

  const track = state.current;
  const dur = durationMs || track?.durationMs || 0;
  const scrubTo = useCallback(
    (clientX: number) => {
      const el = barRef.current;
      if (!el || dur <= 0) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      seek(ratio * dur);
    },
    [dur]
  );

  if (state.canResume && !state.current) {
    return <ResumeStrip inMusicSection={inMusicSection} />;
  }

  if (!track || state.status === "idle") return null;

  const playing = state.status === "playing" || state.status === "loading";
  const pct = dur > 0 ? Math.min(100, (positionMs / dur) * 100) : 0;

  return (
    <div
      className={`${skin}pointer-events-auto relative z-30 overflow-hidden border-t border-line/60 bg-panel/95 backdrop-blur-2xl`}
      data-mini-player=""
    >
      {/* Docked cue: full-width progress hairline along the top edge. */}
      <span className="absolute inset-x-0 top-0 h-[2.5px] overflow-hidden" aria-hidden="true">
        <span className="mini-progress-line block h-full" style={{ width: `${pct}%` }} />
      </span>
      {/* Inside the Music section the bar absorbs the track's artwork as a
          soft glow, Spotify-style — one more cue that it belongs there. */}
      {inMusicSection && track.artworkUrl ? (
        <span className="pointer-events-none absolute inset-0" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={track.artworkUrl}
            alt=""
            draggable={false}
            className="h-full w-full scale-150 object-cover opacity-40 blur-2xl"
          />
          <span className="absolute inset-0 bg-panel/70" />
        </span>
      ) : null}
      <div className="relative z-10 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 pt-3 sm:px-4">
        {/* Left: artwork, meta (with equalizer while playing), heart, share, queue */}
        <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 sm:flex-none sm:basis-80">
          <button
            type="button"
            onClick={onOpenFull}
            onPointerDown={() => unlockAudio()}
            className="group flex min-w-0 flex-1 items-center gap-2.5 text-start transition-opacity hover:opacity-90 sm:gap-3"
            aria-label={translateStaticLabel("Open full player")}
          >
            <Artwork track={track} size={46} className={playing ? "now-playing-ring rounded-xl shadow-md" : "rounded-xl shadow-sm"} />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[13px] font-bold tracking-tight text-ink">{track.title}</span>
                {playing ? (
                  <span className="mini-eq" aria-hidden="true">
                    <span /><span /><span /><span />
                  </span>
                ) : null}
              </span>
              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-mist">
                <span className="truncate">{track.artist}</span>
                {state.error ? <span className="shrink-0 text-danger">· {localizedUi("can't play")}</span> : null}
                {state.buffering ? <span className="shrink-0 text-amber-400">· {localizedUi("buffering…")}</span> : null}
                {state.resolvedQuality && !state.buffering && !state.error ? (
                  <span className="hidden shrink-0 rounded bg-white/8 px-1.5 py-[1px] text-[9.5px] font-semibold text-fog sm:inline">
                    {qualityLabel(state.resolvedQuality)}
                  </span>
                ) : null}
              </span>
            </span>
            <span
              className="hidden shrink-0 text-fog opacity-0 transition-opacity group-hover:opacity-100 sm:block"
              aria-hidden="true"
            >
              <ChevronUpGlyph />
            </span>
          </button>
          <button
            type="button"
            onClick={() => void toggleSave(track, saved)}
            aria-label={saved ? localizedUi("Remove from liked songs") : localizedUi("Save to liked songs")}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-hover sm:h-9 sm:w-9 ${
              saved ? "text-accent" : "text-mist hover:text-ink"
            }`}
          >
            <HeartGlyph size={17} filled={saved} />
          </button>
          {onShare ? (
            <button
              type="button"
              onClick={() => onShare(track)}
              aria-label={`Share ${track.title}`}
              className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink sm:flex sm:h-9 sm:w-9"
              data-share-from-mini=""
              onPointerDown={() => unlockAudio()}
            >
              <ShareGlyph />
            </button>
          ) : null}
          {onOpenQueue && state.queueLength > 0 ? (
            <button
              type="button"
              onClick={onOpenQueue}
              aria-label={`Open queue · ${state.queueLength} tracks`}
              className="hidden h-8 min-w-8 shrink-0 items-center justify-center rounded-full bg-inset px-2 text-[11px] font-bold tabular-nums text-mist transition-colors hover:text-ink sm:flex"
              data-queue-from-mini=""
            >
              {state.queueLength}
            </button>
          ) : null}
        </div>

        {/* Middle: times + scrub (its own row on phones, centred on desktop) */}
        <div className="order-last flex w-full items-center gap-2 sm:order-none sm:w-auto sm:max-w-md sm:flex-1">
          <span className="w-10 shrink-0 text-end text-[11px] tabular-nums text-fog">
            {formatDuration(positionMs)}
          </span>
          <div
            ref={barRef}
            role="slider"
            aria-label={translateStaticLabel("Seek")}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, Math.round(dur))}
            aria-valuenow={Math.round(positionMs)}
            tabIndex={0}
            className="relative flex-1 cursor-pointer touch-none py-2"
            onPointerDown={(e) => {
              e.preventDefault();
              unlockAudio();
              scrubbing.current = true;
              try {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              } catch {}
              scrubTo(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!scrubbing.current) return;
              scrubTo(e.clientX);
            }}
            onPointerUp={() => {
              scrubbing.current = false;
            }}
            onPointerCancel={() => {
              scrubbing.current = false;
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                seek(positionMs + 5000);
              }
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                seek(Math.max(0, positionMs - 5000));
              }
            }}
          >
            <div className="music-scrub">
              <div className="music-scrub-fill" style={{ width: `${pct}%` }} />
              <span className="music-scrub-knob" style={{ insetInlineStart: `${pct}%` }} aria-hidden="true" />
            </div>
          </div>
          <span className="w-10 shrink-0 text-start text-[11px] tabular-nums text-fog">
            {formatDuration(dur)}
          </span>
        </div>

        {/* Right: transport + volume */}
        <div className="flex items-center gap-0.5 sm:gap-1.5">
          <button
            type="button"
            onClick={() => toggleShuffle()}
            aria-label={state.shuffle ? localizedUi("Shuffle is on") : localizedUi("Shuffle is off")}
            aria-pressed={state.shuffle}
            title={state.shuffle ? localizedUi("Shuffle on") : localizedUi("Shuffle off")}
            className={`hidden h-10 w-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-hover min-[400px]:flex sm:h-9 sm:w-9 ${
              state.shuffle ? "text-accent" : "text-mist hover:text-ink"
            }`}
          >
            <ShuffleGlyph />
          </button>
          <button
            type="button"
            onClick={() => void prev()}
            aria-label={translateStaticLabel("Previous track")}
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink sm:h-9 sm:w-9"
            onPointerDown={() => unlockAudio()}
          >
            <PrevGlyph />
          </button>
          <button
            type="button"
            onClick={() => {
              if (playing) pause();
              else void resume();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              stop();
            }}
            aria-label={playing ? "Pause" : "Play"}
            title="Right-click or long-press to stop"
            onPointerDown={() => unlockAudio()}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-strong text-white shadow-md transition-all hover:scale-105 active:scale-95 sm:h-12 sm:w-12 ${playing ? "glow-accent" : ""}`}
          >
            {state.status === "loading" ? <SpinnerGlyph /> : playing ? <PauseGlyph /> : <PlayGlyph />}
          </button>
          <button
            type="button"
            onClick={() => void next()}
            aria-label={translateStaticLabel("Next track")}
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink sm:h-9 sm:w-9"
            data-next-from-mini=""
            onPointerDown={() => unlockAudio()}
          >
            <NextMiniGlyph />
          </button>
          <div className="hidden items-center gap-1.5 ps-1 md:flex">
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
              className="music-volume w-24"
              style={{
                background: `linear-gradient(to right, var(--color-accent) ${state.volume * 100}%, color-mix(in srgb, var(--color-ink) 15%, transparent) ${state.volume * 100}%)`,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ResumeStrip({ inMusicSection = false }: { inMusicSection?: boolean }) {
  const state = usePlayerState();
  if (!state.canResume) return null;
  const skin = inMusicSection ? "music-root " : "";
  return (
    <div
      className={`${skin}pointer-events-auto relative z-30 flex items-center gap-3 border-t border-line/60 bg-panel/95 px-3 py-2 backdrop-blur-2xl`}
      data-mini-player-resume=""
    >
      <span className="min-w-0 flex-1 text-[13px] text-mist"><PersianText text={"Continue where you left off?"} /></span>
      <button
        type="button"
        onClick={() => dismissResume()}
        className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
      >
        <PersianText text={"Dismiss"} />
      </button>
      <button
        type="button"
        onClick={() => void acceptResume()}
        onPointerDown={() => unlockAudio()}
        className="min-h-11 shrink-0 rounded-full bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent/90 sm:min-h-0 sm:px-3 sm:py-1"
      >
        <PersianText text={"Resume"} />
      </button>
    </div>
  );
}

export function Artwork({
  track,
  size,
  className = "",
}: {
  track: MusicTrack;
  size: number;
  className?: string;
}) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const url = track.artworkUrl;
  const broken = !!url && brokenUrl === url;

  if (url && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        key={url}
        src={url}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBrokenUrl(url)}
        className={`shrink-0 rounded-md object-cover bg-inset ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <MusicNote size={Math.round(size * 0.45)} />
    </span>
  );
}

function MusicNote({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function HeartGlyph({ size = 18, filled }: { size?: number; filled?: boolean }) {
  return filled ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  );
}

function PlayGlyph() {
  return (
    <svg className="rtl-mirror translate-x-[0.5px]" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7.5 5.4c0-1.1 1.2-1.8 2.2-1.2l10.2 6.6c.9.6.9 1.9 0 2.4L9.7 19.8c-1 .6-2.2-.1-2.2-1.2V5.4Z" />
    </svg>
  );
}
function PauseGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="4.5" width="4.5" height="15" rx="2" />
      <rect x="13.5" y="4.5" width="4.5" height="15" rx="2" />
    </svg>
  );
}
function PrevGlyph() {
  return (
    <svg className="rtl-mirror" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5.5" width="2.4" height="13" rx="1.2" />
      <path d="M18.4 6.2c.9-.6 2.1 0 2.1 1.1v9.4c0 1.1-1.2 1.7-2.1 1.1l-7.2-4.7a1.3 1.3 0 0 1 0-2.2l7.2-4.7Z" />
    </svg>
  );
}
function NextMiniGlyph() {
  return (
    <svg className="rtl-mirror" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="16.6" y="5.5" width="2.4" height="13" rx="1.2" />
      <path d="M5.6 6.2c-.9-.6-2.1 0-2.1 1.1v9.4c0 1.1 1.2 1.7 2.1 1.1l7.2-4.7a1.3 1.3 0 0 0 0-2.2L5.6 6.2Z" />
    </svg>
  );
}
function ChevronUpGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 15l-6-6-6 6" />
    </svg>
  );
}
function ShuffleGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3h5v5" />
      <path d="M4 20L21 3" />
      <path d="M21 16v5h-5" />
      <path d="M15 15l6 6" />
      <path d="M4 4l5 5" />
    </svg>
  );
}
function ShareGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}
function VolumeGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor" stroke="none" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9.5 9.5 0 0 1 0 13" />
    </svg>
  );
}
function MutedGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor" stroke="none" />
      <path d="M22 9l-6 6M16 9l6 6" />
    </svg>
  );
}
function SpinnerGlyph() {
  return (
    <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
