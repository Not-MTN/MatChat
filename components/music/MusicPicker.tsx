"use client";
import React, { useEffect, useState } from "react";
import { useMusicSearch } from "@/lib/music/client";
import type { MusicTrack } from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";

/**
 * Search list for sharing a track into a chat. Reuses MusicSurface search
 * internals; selecting a track calls onPick and the parent sends a type:"music"
 * message (same optimistic+idempotent path as sendSticker).
 */
export function MusicPicker({
  onPick,
  onClose,
}: {
  onPick: (track: MusicTrack) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 300);
    return () => window.clearTimeout(id);
  }, [q]);

  const search = useMusicSearch(debounced, "all");
  const items = search.data?.items ?? [];

  return (
    <div
      className="flex max-h-[min(420px,70vh)] w-[min(360px,92vw)] flex-col overflow-hidden rounded-2xl border border-line bg-pop shadow-pop"
      data-music-picker=""
      role="dialog"
      aria-label="Search music to share"
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search songs to share…"
          aria-label="Search songs to share"
          className="mc-input min-w-0 flex-1"
          autoFocus
        />
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-full px-2 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
        >
          Close
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {debounced.length < 2 ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist">
            Type at least 2 characters to search free catalogs.
          </p>
        ) : search.isLoading ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist">Searching…</p>
        ) : items.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist">
            {search.data?.providerUnavailable
              ? "Catalog briefly unavailable — try again."
              : "No matches."}
          </p>
        ) : (
          <ul>
            {items.map((t) => (
              <li key={`${t.provider}:${t.trackId}`}>
                <button
                  type="button"
                  onClick={() => onPick(t)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-hover"
                >
                  <Artwork track={t} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">{t.title}</span>
                    <span className="block truncate text-[11px] text-mist">
                      {t.artist}
                      {t.durationMs != null ? ` · ${formatDuration(t.durationMs)}` : ""}
                      {t.provider === "itunes"
                        ? t.previewUrl
                          ? " · 30s preview"
                          : " · no preview"
                        : t.provider === "archive" || t.provider === "jamendo"
                          ? " · full track"
                          : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="border-t border-line px-3 py-1.5 text-[10px] text-fog">
        Full tracks: Internet Archive · Jamendo when keyed · iTunes previews opt-in
      </p>
    </div>
  );
}
