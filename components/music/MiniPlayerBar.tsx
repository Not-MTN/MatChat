"use client";
import React, { useCallback, useRef, useState } from "react";
import {
  pause,
  resume,
  next,
  stop,
  seek,
  unlockAudio,
  usePlayerPosition,
  usePlayerState,
  acceptResume,
  dismissResume,
  type MusicTrack,
} from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";

/**
 * Bottom strip of the main pane (desktop) / above the composer (mobile).
 *
 * Subscribes to BOTH the coarse state and the position clock — it is a leaf, so
 * the 4 Hz tick stops here and never walks the chat tree. Tapping the body opens
 * the full player; the play/pause button drives the singleton directly.
 */
export function MiniPlayerBar({
  onOpenFull,
  onShare,
  onOpenQueue,
}: {
  onOpenFull: () => void;
  /** Opens "Share track to…" for the current track (Phase 4 polish). */
  onShare?: (track: MusicTrack) => void;
  onOpenQueue?: () => void;
}) {
  const state = usePlayerState();
  const { positionMs, durationMs } = usePlayerPosition();
  const barRef = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);

  const track = state.current;
  const dur = (durationMs || track?.durationMs || 0);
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

  // Resume affordance after a reload — NEVER autoplays (browser policy + honesty).
  if (state.canResume && !state.current) {
    return <ResumeStrip />;
  }

  if (!track || state.status === "idle") return null;

  const playing = state.status === "playing" || state.status === "loading";
  const pct = dur > 0 ? Math.min(100, (positionMs / dur) * 100) : 0;

  return (
    <div
      className="pointer-events-auto relative z-30 border-t border-line/60 bg-panel/80 backdrop-blur-2xl"
      data-mini-player=""
      // Larger hit area on phones; safe-area is applied by the bridge wrapper.
      style={{ minHeight: 56 }}
    >
      {/* Scrubbable progress — taller hit target on touch devices. */}
      <div
        ref={barRef}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, Math.round(dur))}
        aria-valuenow={Math.round(positionMs)}
        tabIndex={0}
        className="absolute inset-x-0 top-0 z-10 h-3 -translate-y-1 cursor-pointer touch-none"
        onPointerDown={(e) => {
          e.preventDefault();
          unlockAudio();
          scrubbing.current = true;
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {
            /* older browsers */
          }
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
        <div className="pointer-events-none absolute inset-x-0 top-1.5 h-1 rounded-full bg-inset">
          <div
            className="music-progress-track h-full rounded-full transition-[width] duration-75 ease-linear"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
      <div className="flex items-center gap-2 px-2 py-2 sm:gap-3 sm:px-3">
        <button
          type="button"
          onClick={onOpenFull}
          onPointerDown={() => unlockAudio()}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition-opacity hover:opacity-90 sm:gap-3"
          aria-label="Open full player"
        >
          <Artwork track={track} size={40} className={playing ? "now-playing-ring rounded-md" : "rounded-md"} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-ink">{track.title}</span>
            <span className="block truncate text-[11px] text-mist">
              {track.artist}
              {dur > 0
                ? ` · ${formatDuration(positionMs)} / ${formatDuration(dur)}`
                : positionMs > 0
                  ? ` · ${formatDuration(positionMs)}`
                  : ""}
              {state.error ? " · can't play" : ""}
            </span>
          </span>
        </button>
        {onOpenQueue && state.queueLength > 0 ? (
          <button
            type="button"
            onClick={onOpenQueue}
            aria-label={`Open queue · ${state.queueLength} tracks`}
            className="flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums text-mist transition-colors hover:bg-hover hover:text-ink sm:h-9 sm:min-w-9"
            data-queue-from-mini=""
          >
            {state.queueLength}
          </button>
        ) : null}
        {onShare ? (
          <button
            type="button"
            onClick={() => onShare(track)}
            aria-label={`Share ${track.title}`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink sm:h-9 sm:w-9"
            data-share-from-mini=""
            onPointerDown={() => unlockAudio()}
          >
            <ShareGlyph />
          </button>
        ) : null}
        {state.queueLength > 1 ? (
          <button
            type="button"
            onClick={() => void next()}
            aria-label="Next in queue"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink sm:h-9 sm:w-9"
            data-next-from-mini=""
            onPointerDown={() => unlockAudio()}
          >
            <NextMiniGlyph />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            if (playing) pause();
            else void resume();
          }}
          onContextMenu={(e) => {
            // Long-press / right-click stops and clears the strip.
            e.preventDefault();
            stop();
          }}
          aria-label={playing ? "Pause" : "Play"}
          title="Right-click or long-press to stop"
          onPointerDown={() => unlockAudio()}
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-md transition-all hover:scale-105 active:scale-95 sm:h-9 sm:w-9 ${
            playing ? "glow-accent" : ""
          }`}
        >
          {state.status === "loading" ? <SpinnerGlyph /> : playing ? <PauseGlyph /> : <PlayGlyph />}
        </button>
      </div>
    </div>
  );
}

function ResumeStrip() {
  const state = usePlayerState();
  // Re-read via state so dismiss/accept re-render; the offer lives on the engine.
  if (!state.canResume) return null;
  return (
    <div
      className="pointer-events-auto relative z-30 flex items-center gap-3 border-t border-line/60 bg-panel/80 px-3 py-2 backdrop-blur-2xl"
      data-mini-player-resume=""
    >
      <span className="min-w-0 flex-1 text-[13px] text-mist">Continue where you left off?</span>
      <button
        type="button"
        onClick={() => dismissResume()}
        className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
      >
        Dismiss
      </button>
      <button
        type="button"
        onClick={() => void acceptResume()}
        onPointerDown={() => unlockAudio()}
        className="min-h-11 shrink-0 rounded-full bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent/90 sm:min-h-0 sm:px-3 sm:py-1"
      >
        Resume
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
  // Provider CDNs can be unreachable (offline dev, blocked egress) — fall back
  // to a glyph tile instead of a broken-image icon. Broken-URL state resets via
  // the img key when the track (or URL) changes; onError is the only setter.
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

function PlayGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}
function PauseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
    </svg>
  );
}
function NextMiniGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16 6h2v12h-2V6zM5 18l8.5-6L5 6v12z" />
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
function SpinnerGlyph() {
  return (
    <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
