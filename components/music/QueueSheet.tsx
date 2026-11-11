"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React, { useEffect } from "react";
import {
  clearQueue,
  getQueue,
  moveInQueue,
  playAtIndex,
  removeFromQueue,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";

/**
 * Local queue sheet. No multi-user sync — just the engine's auto-advance list
 * so next/prev/ended stay under the user's control.
 */
export function QueueSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const state = usePlayerState();
  // Re-read queue on every coarse tick (queue mutations emit coarse).
  const tracks = open ? getQueue() : [];
  const idx = state.queueIndex;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="music-root fixed inset-0 z-[65]" data-queue-sheet="" role="presentation">
      <div className="mc-backdrop fade-in absolute inset-0 backdrop-blur-[2px]" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={translateStaticLabel("Play queue")}
        onClick={(e) => e.stopPropagation()}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[min(520px,80vh)] w-full max-w-lg flex-col rounded-t-3xl border border-line/50 bg-panel/95 shadow-modal backdrop-blur-xl sm:bottom-auto sm:top-1/2 sm:max-h-[min(560px,85vh)] sm:-translate-y-1/2 sm:rounded-3xl"
      >
        <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
          <div>
            <h2 className="text-[15px] font-bold text-ink"><PersianText text={"Queue"} /></h2>
            <p className="text-[11px] text-fog">
              {tracks.length === 0
                ? localizedUi("Empty — play a search result or tap Play all")
                : `${tracks.length} track${tracks.length === 1 ? "" : "s"} · this device only`}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {tracks.length > 0 ? (
              <button
                type="button"
                onClick={() => clearQueue()}
                className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
              >
                Clear
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
            >
              <PersianText text={"Close"} />
            </button>
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {tracks.length === 0 ? (
            <li className="px-3 py-10 text-center text-[13px] text-mist">
              <PersianText text={"Nothing queued. From Music, tap"} /> <span className="font-semibold"><PersianText text={"Play all"} /></span> or
              the <span className="font-semibold">+</span> <PersianText text={"on a row."} />
            </li>
          ) : (
            tracks.map((t, i) => (
              <QueueRow
                key={`${t.provider}:${t.trackId}:${i}`}
                track={t}
                index={i}
                count={tracks.length}
                active={i === idx}
                playing={
                  state.status === "playing" || state.status === "loading"
                    ? i === idx
                    : false
                }
              />
            ))
          )}
        </ul>
      </div>
    </div>
  );
}

function QueueRow({
  track,
  index,
  count,
  active,
  playing,
}: {
  track: MusicTrack;
  index: number;
  count: number;
  active: boolean;
  playing: boolean;
}) {
  return (
    <li
      className={`flex items-center gap-2 rounded-xl px-2 py-1.5 transition-all ${
        active ? "bg-accent/[0.08] now-playing-ring" : "hover:bg-hover"
      }`}
    >
      <span
        className={`w-5 shrink-0 text-center text-[11px] font-bold tabular-nums ${
          active ? "text-accent" : "text-fog"
        }`}
        aria-hidden="true"
      >
        {playing ? "▶" : index + 1}
      </span>
      <button
        type="button"
        onClick={() => void playAtIndex(index)}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
        aria-label={playing ? `Playing ${track.title}` : `Play ${track.title}`}
      >
        <Artwork track={track} size={40} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[13px] font-semibold ${active ? "text-accent" : "text-ink"}`}>
            {track.title}
          </span>
          <span className="block truncate text-[11px] text-mist">
            {track.artist}
            {track.durationMs != null ? ` · ${formatDuration(track.durationMs)}` : ""}
          </span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => moveInQueue(index, index - 1)}
          disabled={index === 0}
          aria-label={`Move ${track.title} up in queue`}
          className="flex h-11 w-7 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink disabled:opacity-25 touch-manipulation sm:h-8 sm:w-6"
          data-queue-move-up=""
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => moveInQueue(index, index + 1)}
          disabled={index === count - 1}
          aria-label={`Move ${track.title} down in queue`}
          className="flex h-11 w-7 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink disabled:opacity-25 touch-manipulation sm:h-8 sm:w-6"
          data-queue-move-down=""
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M19 12l-7 7-7-7" />
          </svg>
        </button>
      </span>
      <button
        type="button"
        onClick={() => removeFromQueue(index)}
        aria-label={`Remove ${track.title} from queue`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink touch-manipulation sm:h-8 sm:w-8"
      >
        ×
      </button>
    </li>
  );
}
