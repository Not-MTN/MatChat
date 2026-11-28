"use client";
import { useFormat, useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "@/components/use-dialog-focus";
import { useQueryClient } from "@tanstack/react-query";
import { toastBad, toastOk } from "@/lib/ui-toast";
import {
  clearQueue,
  getQueue,
  moveInQueue,
  playAtIndex,
  removeFromQueue,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { setAutoplayRadio, useDspState } from "@/lib/audio-dsp";
import { formatDuration } from "@/components/chat/uploads";
import {
  CloseXIcon,
  MusicNoteIcon,
  RadioWaveIcon,
  SparklePrismIcon,
  VinylDiscIcon,
} from "@/components/ui/AppIcons";
import { Artwork } from "./MiniPlayerBar";

/**
 * Smart Queue 2.0: Now Playing Hero + Up Next Reorderable Deck +
 * Save Queue as Personal Playlist + Smart Autoplay Radio toggle.
 */
export function QueueSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const localizedUi = useUiText();
  const fmt = useFormat();
  const translateStaticLabel = usePersianText();
  const state = usePlayerState();
  const dsp = useDspState();
  const qc = useQueryClient();

  const [saveOpen, setSaveOpen] = useState(false);
  const dialogEl = useRef<HTMLDivElement | null>(null);
  useDialogFocus(open, dialogEl);
  const [playlistTitle, setPlaylistTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const draggingIndex = useRef<number | null>(null);

  const tracks = open ? getQueue() : [];
  const idx = state.queueIndex;
  const currentTrack = idx >= 0 && idx < tracks.length ? tracks[idx] : state.current;
  const upcomingCount = idx < 0 ? tracks.length : Math.max(0, tracks.length - idx - 1);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const saveQueueAsPlaylist = async () => {
    const title = playlistTitle.trim() || `Queue Mix · ${fmt.day(new Date())}`;
    const songIds = tracks
      .filter((t) => t.provider === "matchat")
      .map((t) => t.trackId)
      .slice(0, 100);
    if (!songIds.length) { toastBad("There are no catalog songs to save"); return; }
    setSaving(true);
    try {
      const res = await fetch("/api/music/playlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description: `${tracks.length} tracks saved from Now Playing queue`,
          origin: "user",
          visibility: "private",
          songIds,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as { error?: string } | null;
        toastBad(d?.error || localizedUi("Could not save playlist"));
        return;
      }
      toastOk("Saved queue as playlist!");
      setPlaylistTitle("");
      setSaveOpen(false);
      void qc.invalidateQueries({ queryKey: ["music", "playlists"] });
    } catch {
      toastBad("Could not save playlist");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="music-root fixed inset-0 z-[65]" data-queue-sheet="" role="presentation">
      <div
        className="mc-backdrop fade-in absolute inset-0"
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
        aria-label={translateStaticLabel("Play queue")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[86dvh] w-full max-w-lg flex-col rounded-t-3xl border border-line/60 bg-panel pb-[env(safe-area-inset-bottom)] shadow-modal sm:bottom-auto sm:top-1/2 sm:max-h-[min(600px,86vh)] sm:-translate-y-1/2 sm:rounded-3xl"
      >
        {/* Header + Smart Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-4 py-3">
          <div className="min-w-0">
            <h2 className="inline-flex items-center gap-1.5 text-[15px] font-extrabold text-ink">
              <MusicNoteIcon size={15} className="text-accent" />
              <PersianText text={"Queue"} />
            </h2>
            <p className="truncate text-[11px] text-fog">
              {tracks.length === 0
                ? localizedUi("Empty — this device only")
                : `${tracks.length} track${tracks.length === 1 ? "" : "s"} · this device only · ${
                    dsp.autoplayRadio ? localizedUi("Autoplay Radio ON") : localizedUi("Queue stops at end")
                  }`}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAutoplayRadio(!dsp.autoplayRadio)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                dsp.autoplayRadio
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                  : "border border-line bg-panel-2 text-mist hover:text-ink"
              }`}
              title={localizedUi("Auto-queue similar vibe songs when queue finishes")}
              aria-label={localizedUi("Autoplay radio")}
              aria-pressed={dsp.autoplayRadio}
            >
              <RadioWaveIcon size={12} />
              <span>∞</span>
            </button>
            {tracks.length > 0 && (
              <button
                type="button"
                onClick={() => setSaveOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-panel-2 px-2.5 py-1 text-[11px] font-bold text-ink hover:bg-hover"
              >
                <SparklePrismIcon size={11} className="text-accent" />
                <span>{localizedUi("Save")}</span>
              </button>
            )}
            {tracks.length > 0 ? (
              <button
                type="button"
                onClick={() => { if (window.confirm(localizedUi("Clear the queue? Playback will continue."))) clearQueue(); }}
                className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
              >
                Clear
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label={translateStaticLabel("Close")}
              className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
            >
              <CloseXIcon size={14} />
            </button>
          </div>
        </div>

        {/* Inline Save-as-Playlist Drawer */}
        {saveOpen && tracks.length > 0 && (
          <div className="flex items-center gap-2 border-b border-line/60 bg-inset/40 px-4 py-2.5">
            <input
              aria-label={localizedUi("Playlist name")}
              value={playlistTitle}
              onChange={(e) => setPlaylistTitle(e.target.value.slice(0, 80))}
              placeholder={localizedUi("Playlist name (e.g. Late Night Queue)…")}
              className="mc-input flex-1 text-xs"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveQueueAsPlaylist()}
              className="shrink-0 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              {saving ? "…" : localizedUi("Create")}
            </button>
          </div>
        )}

        {saveOpen && tracks.length > 0 ? <p className="px-4 py-1 text-[11px] text-fog">{localizedUi("Only the first 100 catalog songs can be saved to a playlist.")}</p> : null}

        {/* Now Playing Hero Banner */}
        {currentTrack && (
          <div className="mx-3 mt-3 flex items-center gap-3 rounded-2xl border border-accent/30 bg-gradient-to-r from-accent/15 via-panel-2 to-fuchsia-500/10 p-2.5">
            <Artwork track={currentTrack} size={46} />
            <div className="min-w-0 flex-1">
              <div className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-accent">
                <VinylDiscIcon
                  size={12}
                  className={state.status === "playing" ? "animate-spin" : ""}
                />
                <span>{state.status === "playing" ? localizedUi("Now Playing") : state.status === "loading" ? localizedUi("Loading") : state.status === "error" ? localizedUi("Playback failed") : localizedUi("Paused")}</span>
              </div>
              <div className="truncate text-[13px] font-bold text-ink">
                {currentTrack.title}
              </div>
              <div className="truncate text-[11px] text-mist">
                {currentTrack.artist}
              </div>
            </div>
          </div>
        )}

        {/* Queue List */}
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {tracks.length === 0 ? (
            <li className="px-3 py-10 text-center text-[13px] text-mist">
              <PersianText text={"Nothing queued. From Music, tap"} />{" "}
              <span className="font-semibold">
                <PersianText text={"Play all"} />
              </span>{" "}
              or the <span className="font-semibold">+</span>{" "}
              <PersianText text={"on a row."} />
            </li>
          ) : (
            <>
              {state.shuffle ? <li className="px-2 py-1 text-[11px] text-fog">{localizedUi("Shuffle is on; playback order may differ from this list.")}</li> : null}
              {tracks.map((t, i) => (
                <React.Fragment key={`${t.provider}:${t.trackId}:${i}`}>
                {i === 0 && idx > 0 ? <li className="px-2 pt-2 text-[10px] font-bold uppercase text-fog">{localizedUi("Earlier in queue")}</li> : null}
                {i === idx ? <li className="px-2 pt-2 text-[10px] font-bold uppercase text-fog">{localizedUi("Current track")}</li> : null}
                {(i === idx + 1 || (idx < 0 && i === 0)) && upcomingCount > 0 ? <li className="px-2 pt-2 text-[10px] font-bold uppercase text-fog">{localizedUi("Up next")} ({upcomingCount})</li> : null}
                <QueueRow
                  track={t}
                  index={i}
                  count={tracks.length}
                  active={i === idx}
                  onDragStart={() => { draggingIndex.current = i; }}
                  onDragEnd={() => { draggingIndex.current = null; }}
                  onDragOver={(event) => { if (draggingIndex.current !== null) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }}
                  onDrop={(event) => {
                    if (draggingIndex.current === null) return;
                    event.preventDefault();
                    moveInQueue(draggingIndex.current, i);
                    draggingIndex.current = null;
                  }}
                  playing={
                    state.status === "playing" || state.status === "loading"
                      ? i === idx
                      : false
                  }
                />
                </React.Fragment>
              ))}
            </>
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
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  track: MusicTrack;
  index: number;
  count: number;
  active: boolean;
  playing: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (event: React.DragEvent<HTMLLIElement>) => void;
  onDrop: (event: React.DragEvent<HTMLLIElement>) => void;
}) {
  return (
    <li
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`flex items-center gap-2 rounded-xl px-2 py-1.5 transition-colors ${
        active ? "bg-accent/[0.08] now-playing-ring" : "hover:bg-hover"
      }`}
    >
      <span draggable onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(index)); onDragStart(); }} onDragEnd={onDragEnd}
        title="Drag to reorder; use the move buttons with a keyboard or touch"
        data-queue-drag=""
        className={`w-5 shrink-0 cursor-grab text-center text-[11px] font-bold tabular-nums ${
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
          className="flex h-9 w-7 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink disabled:opacity-25 touch-manipulation sm:h-8 sm:w-6"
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
          className="flex h-9 w-7 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink disabled:opacity-25 touch-manipulation sm:h-8 sm:w-6"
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
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink touch-manipulation sm:h-8 sm:w-8"
      >
        ×
      </button>
    </li>
  );
}
