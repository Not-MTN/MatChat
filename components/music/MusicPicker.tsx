"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useEscapeClose } from "@/components/use-escape-close";
import React, { useEffect, useState } from "react";
import { useCatalogSearch, type CatalogSong } from "@/lib/music/client";
import { songToTrack } from "@/lib/music/song-track";
import type { MusicTrack } from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";

/**
 * Search list for sharing a track into a chat — over the ADMIN-CURATED catalog
 * (no external providers). Selecting a track calls onPick and the parent sends
 * a type:"music" message whose snapshot travels with it, so every recipient can
 * play the song from the shared library.
 */
export function MusicPicker({
  onPick,
  onClose,
}: {
  onPick: (track: MusicTrack) => void;
  onClose: () => void;
}) {
  const translateStaticLabel = usePersianText();
  useEscapeClose(true, onClose);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  const search = useCatalogSearch(debounced, debounced.length >= 2);
  const items: CatalogSong[] = search.data?.items ?? [];

  return (
    <div
      className="flex max-h-[min(420px,70vh)] w-[min(360px,92vw)] flex-col overflow-hidden rounded-2xl border border-line/60 bg-pop/95 shadow-pop backdrop-blur-sm"
      data-music-picker=""
      role="dialog"
      aria-label={translateStaticLabel("Search music to share")}
    >
      <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          dir="auto" placeholder={translateStaticLabel("Search songs to share…")}
          aria-label={translateStaticLabel("Search songs to share")}
          className="mc-input min-w-0 flex-1"
          autoFocus
        />
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-full px-2 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
        >
          <PersianText text={"Close"} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {debounced.length < 2 ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist">
            <PersianText text={"Type at least 2 characters to search your library."} />
          </p>
        ) : search.isLoading ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist"><PersianText text={"Searching…"} /></p>
        ) : items.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-mist"><PersianText text={"No matches in the catalog."} /></p>
        ) : (
          <ul>
            {items.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onPick(songToTrack(s))}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-start transition-colors hover:bg-hover"
                >
                  <Artwork
                    track={{ provider: "matchat", trackId: s.id, title: s.title, artist: s.artist, artworkUrl: s.artworkUrl }}
                    size={40}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">{s.title}</span>
                    <span className="block truncate text-[11px] text-mist">
                      {s.artist}
                      {s.durationMs != null ? ` · ${formatDuration(s.durationMs)}` : ""}
                      {s.addedBy ? ` · by ${s.addedBy}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="border-t border-line/60 px-3 py-1.5 text-[10px] text-fog">
        <PersianText text={"From your library — curated by your admins"} />
      </p>
    </div>
  );
}
