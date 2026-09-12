"use client";
import React, { useEffect, useMemo, useState } from "react";
import {
  playMusicBatch,
  playMusicTrack,
  useHistoryRecorder,
  useIsTrackSaved,
  useMusicSearch,
  usePlayHistory,
  useSavedTracks,
  useToggleSave,
} from "@/lib/music/client";
import {
  addToQueue,
  pause,
  resume,
  unlockAudio,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { toast } from "sonner";
import { formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";
import { ArrowBack } from "@/components/chat/icons";
import { ShareTrackToChat } from "./ShareTrackToChat";
import { useCurrentUserId } from "@/lib/current-user";

/**
 * Music discovery surface — a mode of the main pane, not a route.
 *
 * Sections: Search · Recently Played · Saved. No "Recommended" (no recommender
 * data without a provider that gives one). Playback goes through the global
 * player; closing this surface never stops the music.
 */
export function MusicSurface({ onBack }: { onBack: () => void }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [provider, setProvider] = useState<"all" | "itunes" | "archive">("all");
  const [shareTrack, setShareTrack] = useState<MusicTrack | null>(null);
  const currentUserId = useCurrentUserId();

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 300);
    return () => window.clearTimeout(id);
  }, [q]);

  useHistoryRecorder();

  const search = useMusicSearch(debounced, provider);
  const history = usePlayHistory();
  const saved = useSavedTracks();

  const searching = debounced.length >= 2;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas" data-music-surface="">
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
        >
          <ArrowBack />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-[16px] font-bold text-ink">Music</h1>
          <p className="truncate text-[11px] text-fog">Browse, play, share — free catalogs only</p>
        </div>
      </header>

      <div className="shrink-0 border-b border-line bg-panel px-3 py-2.5">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search songs, artists…"
          aria-label="Search music"
          className="mc-input w-full"
          autoFocus
        />
        <div className="mt-2 flex gap-1.5">
          {(
            [
              ["all", "All"],
              ["itunes", "iTunes"],
              ["archive", "Archive"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setProvider(id)}
              className={`rounded-full px-3 py-1 text-[12px] font-semibold transition-colors ${
                provider === id
                  ? "bg-accent text-white"
                  : "bg-inset text-mist hover:bg-hover hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
        style={{ paddingBottom: "calc(6rem + var(--mc-mini-player-h, 0px))" }}
      >
        {searching ? (
          <SearchSection
            loading={search.isLoading}
            error={search.isError}
            unavailable={!!search.data?.providerUnavailable}
            items={search.data?.items ?? []}
            live={!!search.data?.live}
            onShare={setShareTrack}
          />
        ) : (
          <>
            <Section title="Recently played">
              {history.isLoading ? (
                <Quiet>Loading…</Quiet>
              ) : (history.data?.items.length ?? 0) === 0 ? (
                <Quiet>Nothing yet — play a track and it shows up here.</Quiet>
              ) : (
                <TrackList
                  items={(history.data?.items ?? []).map((r) => r.track)}
                  source="library"
                  onShare={setShareTrack}
                />
              )}
            </Section>
            <Section title="Saved">
              {saved.isLoading ? (
                <Quiet>Loading…</Quiet>
              ) : (saved.data?.items.length ?? 0) === 0 ? (
                <Quiet>Tap the heart on any track to keep it here.</Quiet>
              ) : (
                <TrackGrid
                  items={(saved.data?.items ?? []).map((r) => r.track)}
                  source="library"
                  onShare={setShareTrack}
                />
              )}
            </Section>
            <p className="mt-6 px-1 text-center text-[11px] leading-snug text-fog">
              Previews courtesy of iTunes. Full tracks from the Internet Archive.
              MatChat never rehosts the audio — your browser streams it directly.
            </p>
          </>
        )}
      </div>
      <ShareTrackToChat
        open={!!shareTrack}
        track={shareTrack}
        onClose={() => setShareTrack(null)}
        currentUserId={currentUserId}
      />
    </div>
  );
}

function SearchSection({
  loading,
  error,
  unavailable,
  items,
  live,
  onShare,
}: {
  loading: boolean;
  error: boolean;
  unavailable: boolean;
  items: MusicTrack[];
  live: boolean;
  onShare?: (t: MusicTrack) => void;
}) {
  if (loading) return <Quiet>Searching…</Quiet>;
  if (error) return <Quiet>Couldn&apos;t reach the catalog. Try again in a moment.</Quiet>;
  if (items.length === 0) {
    return (
      <Quiet>
        {unavailable
          ? "Catalog is briefly unavailable — try again shortly."
          : "No matches. Try a different spelling or provider."}
      </Quiet>
    );
  }
  return (
    <Section title={live ? "Results" : "Results (cached)"}>
      <TrackList items={items} source="search" onShare={onShare} />
    </Section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-wide text-fog">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="px-1 py-6 text-center text-[13px] text-mist">{children}</p>;
}

function TrackList({
  items,
  source,
  onShare,
}: {
  items: MusicTrack[];
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
}) {
  // De-dupe by (provider, trackId) while preserving order.
  const unique = useMemo(() => {
    const seen = new Set<string>();
    const out: MusicTrack[] = [];
    for (const t of items) {
      const k = `${t.provider}:${t.trackId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
    return out;
  }, [items]);

  const playAll = () => {
    if (unique.length === 0) return;
    void playMusicBatch(unique, 0, source === "search" ? "search" : "library");
  };

  return (
    <div>
      {unique.length > 1 ? (
        <div className="mb-1.5 flex justify-end">
          <button
            type="button"
            onClick={playAll}
            onPointerDown={() => unlockAudio()}
            className="min-h-9 rounded-full px-3 py-1.5 text-[12px] font-semibold text-accent hover:bg-accent/10 touch-manipulation"
            data-play-all=""
          >
            Play all · {unique.length}
          </button>
        </div>
      ) : null}
      <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
        {unique.map((t, i) => (
          <li key={`${t.provider}:${t.trackId}`} className={i > 0 ? "border-t border-line" : ""}>
            <TrackRow track={t} source={source} onShare={onShare} queue={unique} index={i} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function TrackGrid({
  items,
  source,
  onShare,
}: {
  items: MusicTrack[];
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
}) {
  // Grid tiles stay play-only (one tap target); share lives on the list rows and the player.
  void onShare;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {items.map((t) => (
        <TrackTile key={`${t.provider}:${t.trackId}`} track={t} source={source} />
      ))}
    </div>
  );
}

function TrackRow({
  track,
  source,
  onShare,
  queue,
  index,
}: {
  track: MusicTrack;
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
  queue?: MusicTrack[];
  index?: number;
}) {
  const player = usePlayerState();
  const isCurrent =
    player.current?.provider === track.provider && player.current?.trackId === track.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");
  const savedQ = useIsTrackSaved(track);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;
  const noPreview =
    track.provider === "itunes" && !track.previewUrl && !track.sourceUrl;

  const onPlay = async () => {
    if (noPreview) return;
    if (playing) {
      pause();
      return;
    }
    if (isCurrent && player.status === "paused") {
      await resume();
      return;
    }
    // Play from this row as the start of the visible list so next/ended continue.
    if (queue && queue.length > 1 && typeof index === "number") {
      await playMusicBatch(queue, index, source === "search" ? "search" : "library");
      return;
    }
    await playMusicTrack(track, source);
  };

  const onAddQueue = () => {
    const added = addToQueue(track);
    toast(added ? "Added to queue" : "Already in queue");
  };

  return (
    <div className="flex items-center gap-3 px-2.5 py-2 transition-colors hover:bg-hover">
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        disabled={noPreview}
        aria-label={playing ? "Pause" : noPreview ? "No preview available" : `Play ${track.title}`}
        className="relative shrink-0 touch-manipulation"
      >
        <Artwork track={track} size={48} />
        <span className="absolute inset-0 flex items-center justify-center rounded-md bg-black/35 text-white opacity-0 transition-opacity hover:opacity-100">
          {playing ? <PauseMini /> : <PlayMini />}
        </span>
      </button>
      <button
        type="button"
        onClick={() => void onPlay()}
        disabled={noPreview}
        className="min-w-0 flex-1 text-left disabled:opacity-60"
      >
        <span className={`block truncate text-[14px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
          {track.title}
        </span>
        <span className="block truncate text-[12px] text-mist">
          {track.artist}
          {track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
          {noPreview ? " · no preview" : track.provider === "itunes" ? " · preview" : ""}
        </span>
      </button>
      <button
        type="button"
        onClick={onAddQueue}
        aria-label={`Add ${track.title} to queue`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-ink"
        data-add-queue=""
        title="Add to queue"
      >
        <QueueMini />
      </button>
      {onShare && track.provider !== "matchat" ? (
        <button
          type="button"
          onClick={() => onShare(track)}
          aria-label={`Share ${track.title}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-ink"
          data-share-from-surface=""
        >
          <ShareMini />
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => void toggleSave(track, saved)}
        aria-label={saved ? "Remove from library" : "Save to library"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          saved ? "text-accent" : "text-fog hover:bg-hover hover:text-ink"
        }`}
      >
        <Heart filled={saved} />
      </button>
    </div>
  );
}

function TrackTile({
  track,
  source,
}: {
  track: MusicTrack;
  source: "search" | "library";
}) {
  const player = usePlayerState();
  const isCurrent =
    player.current?.provider === track.provider && player.current?.trackId === track.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");

  return (
    <button
      type="button"
      onClick={() => {
        if (playing) pause();
        else if (isCurrent) void resume();
        else void playMusicTrack(track, source);
      }}
      onPointerDown={() => unlockAudio()}
      className="group flex flex-col overflow-hidden rounded-xl border border-line bg-panel text-left transition-colors hover:bg-hover touch-manipulation"
    >
      <div className="relative aspect-square w-full bg-inset">
        {track.artworkUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={track.artworkUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-accent/50">
            <MusicGlyph />
          </span>
        )}
        <span className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
          {playing ? <PauseMini /> : <PlayMini />}
        </span>
      </div>
      <span className="px-2.5 py-2">
        <span className={`block truncate text-[13px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
          {track.title}
        </span>
        <span className="block truncate text-[11px] text-mist">{track.artist}</span>
      </span>
    </button>
  );
}

function PlayMini() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}
function PauseMini() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
    </svg>
  );
}
function QueueMini() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h12M4 12h12M4 18h8" />
      <path d="M18 9v8M14 13h8" />
    </svg>
  );
}
function ShareMini() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}
function Heart({ filled }: { filled: boolean }) {
  return filled ? (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  ) : (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  );
}
function MusicGlyph() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}
