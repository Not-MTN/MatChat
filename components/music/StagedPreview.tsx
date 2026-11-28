"use client";
import { useT as useUiText } from "@/lib/i18n";
import React, { useEffect, useRef, useState, useCallback } from "react";

export function AudioPreviewPlayer({
  file,
  url,
  title,
  compact,
}: {
  file?: File | null;
  url?: string | null;
  title?: string;
  compact?: boolean;
}) {
  const localizedUi = useUiText();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const src = url || blobUrl;

  // A File has no URL until one is minted for it, and that URL must be revoked
  // when the file leaves the preview. createObjectURL/revokeObjectURL are an
  // external resource keyed to the `file` prop, so mirroring it into state is
  // only possible here — not an accidental effect loop. A single setState keeps
  // the resource and its revocation paired in one place.
  useEffect(() => {
    const u = file ? URL.createObjectURL(file) : null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    setBlobUrl(u);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [file]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => {
      setCurrentTime(el.currentTime);
      if (el.duration) setProgress(el.currentTime / el.duration);
    };
    const onLoaded = () => {
      if (Number.isFinite(el.duration)) setDuration(el.duration);
    };
    const onEnded = () => {
      setPlaying(false);
      setProgress(0);
    };
    const onError = () => setError("Can't play this file");
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onLoaded);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onLoaded);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
    };
  }, [src]);

  const toggle = useCallback(() => {
    const el = audioRef.current;
    if (!el || !src) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      setError(null);
      el.play()
        .then(() => setPlaying(true))
        .catch(() => setError("Playback blocked — tap again"));
    }
  }, [playing, src]);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    const t = pct * duration;
    el.currentTime = t;
    setProgress(pct);
  };

  // Keyboard parity for the seek bars (arrow keys nudge 5s).
  const seekBy = (deltaSec: number) => {
    const el = audioRef.current;
    if (!el || !duration) return;
    const t = Math.max(0, Math.min(duration, el.currentTime + deltaSec));
    el.currentTime = t;
    setProgress(t / duration);
  };
  const barKeyboard = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekBy(-5);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      seekBy(5);
    }
  };

  if (!src) return null;

  const fmt = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  if (compact) {
    return (
      <div className="flex items-center gap-2 rounded-full bg-inset px-2.5 py-1.5">
        <audio ref={audioRef} src={src} preload="metadata" />
        <button
          type="button"
          onClick={toggle}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-sm transition-transform hover:scale-105 active:scale-95"
          aria-label={playing ? localizedUi("Pause preview") : localizedUi("Play preview")}
        >
          {playing ? (
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
              <rect x="2" y="2" width="2.5" height="8" rx="0.5" />
              <rect x="7.5" y="2" width="2.5" height="8" rx="0.5" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" className="translate-x-[1px]">
              <path d="M2 1.5 L10 6 L2 10.5 Z" />
            </svg>
          )}
        </button>
        <div
          className="h-1 flex-1 cursor-pointer rounded-full bg-panel"
          role="slider"
          tabIndex={0}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration || 0)}
          aria-valuenow={Math.round(currentTime)}
          onClick={seek}
          onKeyDown={barKeyboard}
        >
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress * 100}%` }} />
        </div>
        <span className="text-[10px] tabular-nums text-mist">
          {fmt(currentTime)}
          {duration ? ` / ${fmt(duration)}` : ""}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-line/60 bg-panel/80 p-2.5">
      <audio ref={audioRef} src={src} preload="metadata" />
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={toggle}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-md transition-transform hover:scale-105 active:scale-95"
          aria-label={playing ? localizedUi("Pause preview") : localizedUi("Play preview")}
        >
          {playing ? (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
              <rect x="2.5" y="2" width="3" height="10" rx="1" />
              <rect x="8.5" y="2" width="3" height="10" rx="1" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" className="translate-x-[1px]">
              <path d="M3 2 L12 7 L3 12 Z" />
            </svg>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] font-semibold text-ink">{title || localizedUi("Preview")}</p>
          <div
            className="mt-1 h-1.5 cursor-pointer rounded-full bg-inset"
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration || 0)}
            aria-valuenow={Math.round(currentTime)}
            onClick={seek}
            onKeyDown={barKeyboard}
          >
            <div className="h-full rounded-full bg-accent transition-[width] duration-100" style={{ width: `${progress * 100}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-[10px] tabular-nums text-fog">
            <span>{fmt(currentTime)}</span>
            <span>{duration ? fmt(duration) : "--:--"}</span>
          </div>
          {error && <p className="mt-1 text-[10px] text-danger">{error}</p>}
        </div>
      </div>
    </div>
  );
}

export function QualityBadge({ quality }: { quality?: string }) {
  if (!quality) return null;
  const map: Record<string, string> = {
    high: "320 kbps",
    medium: "192 kbps",
    low: "120 kbps",
    auto: "Auto",
  };
  return (
    <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-bold text-accent">
      {map[quality] || quality}
    </span>
  );
}
