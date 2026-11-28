"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import {
  playMusicBatch,
  playMusicTrack,
  useIsTrackSaved,
  useToggleSave,
  type CatalogSong,
} from "@/lib/music/client";
import { songToTrack } from "@/lib/music/song-track";
import {
  addToQueue,
  pause,
  resume,
  unlockAudio,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { toastInfo } from "@/lib/ui-toast";
import { Artwork } from "./MiniPlayerBar";
import { MUSIC_PAGE_PAD_BOTTOM } from "./music-section";
import { Heart } from "./MusicSurface";

/** The album-shaped value the Library passes up when a tile is opened. */
export type AlbumView = {
  name: string;
  artist: string;
  coverUrl: string | null;
  songs: CatalogSong[];
};

/**
 * One album, opened as a main-pane mode. Albums are not a stored table — they
 * are grouped client-side from song metadata (album + artist) — so this sheet
 * is a view over `songs`, not a fetch. Tapping an album no longer starts
 * playback blind; it shows the track list, where the big Play all (or an
 * individual row) starts the music with the same queue/player as everywhere
 * else.
 */
export function AlbumSheet({
  album,
  onBack,
  onShare,
}: {
  album: AlbumView;
  onBack: () => void;
  onShare?: (track: MusicTrack) => void;
}) {
  const translateStaticLabel = usePersianText();
  const player = usePlayerState();
  // Albums play in track order — numbered tracks first (in number order),
  // unnumbered ones after, each group kept stable by title.
  const songs = React.useMemo(() => {
    const withOrder = album.songs.map((s, i) => ({ s, i }));
    withOrder.sort((a, b) => {
      const ta = a.s.trackNumber ?? null;
      const tb = b.s.trackNumber ?? null;
      if (ta != null && tb != null && ta !== tb) return ta - tb;
      if (ta != null && tb == null) return -1;
      if (ta == null && tb != null) return 1;
      const byTitle = a.s.title.localeCompare(b.s.title);
      return byTitle !== 0 ? byTitle : a.i - b.i;
    });
    return withOrder.map((x) => x.s);
  }, [album.songs]);
  const tracks = songs.map(songToTrack);
  const currentIsFromAlbum = tracks.some(
    (t) =>
      player.current?.provider === t.provider && player.current?.trackId === t.trackId
  );
  const shelfPlaying = currentIsFromAlbum && player.status === "playing";

  const playAll = (start = 0) => {
    if (tracks.length) void playMusicBatch(tracks, start, "library");
  };

  // In-place pane, not a modal — publish its bar height so the docked mini
  // player clears it, exactly as PlaylistSheet does.
  const topbarRef = useTopbarHeight();

  return (
    <div className="music-root music-surface-bg flex h-full min-h-0 flex-1 flex-col" data-album-sheet="">
      <header
        ref={topbarRef}
        className="flex shrink-0 items-center gap-2 border-b border-line/60 bg-panel px-3 py-2.5"
      >
        <button
          type="button"
          onClick={onBack}
          className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
          aria-label={translateStaticLabel("Back")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[16px] font-bold text-ink">{album.name}</h1>
          <p className="truncate text-[11px] text-fog">
            Album · {songs.length} song{songs.length === 1 ? "" : "s"} · {album.artist}
          </p>
        </div>
      </header>

      <div
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
        style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: MUSIC_PAGE_PAD_BOTTOM }}
      >
        {/* Cover header */}
        <div className="mb-4 flex items-center gap-4 px-1">
          <span className="relative h-28 w-28 shrink-0 overflow-hidden rounded-2xl border border-line/60 bg-panel-2 shadow-lg">
            {album.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={album.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-accent/50">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                </svg>
              </span>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[18px] font-bold leading-tight text-ink">{album.name}</h2>
            <p className="mt-0.5 text-[12px] text-mist">{album.artist}</p>
            <p className="mt-0.5 text-[11px] text-fog">
              {songs.length} song{songs.length === 1 ? "" : "s"}
              {songs.length > 0 ? " · " + formatAlbumLength(songs) : ""}
            </p>
            {songs.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  unlockAudio();
                  if (shelfPlaying) pause();
                  else if (currentIsFromAlbum) void resume();
                  else playAll();
                }}
                onPointerDown={() => unlockAudio()}
                data-play-album=""
                className="mt-3 flex min-h-11 items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-strong px-5 text-[13px] font-bold text-white shadow-lg transition-colors hover:scale-105 hover:shadow-xl active:scale-95 sm:min-h-0 sm:py-2"
              >
                {shelfPlaying ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                )}
                {shelfPlaying ? "Pause" : "Play all"}
              </button>
            ) : null}
          </div>
        </div>

        {/* Tracks */}
        {songs.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-mist">
            <PersianText text={"Nothing here yet."} />
          </p>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {songs.map((s, i) => (
              <AlbumRow
                key={s.id}
                song={s}
                index={i}
                tracks={tracks}
                onShare={onShare}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Sum of the album's known durations, or "" when any track is unmeasured. */
function formatAlbumLength(songs: CatalogSong[]): string {
  let total = 0;
  for (const s of songs) {
    if (s.durationMs == null) return "";
    total += s.durationMs;
  }
  return formatDuration(total);
}

function AlbumRow({
  song,
  index,
  tracks,
  onShare,
}: {
  song: CatalogSong;
  index: number;
  tracks: MusicTrack[];
  onShare?: (t: MusicTrack) => void;
}) {
  const localizedUi = useUiText();
  const track = songToTrack(song);
  const player = usePlayerState();
  const isCurrent =
    player.current?.provider === track.provider && player.current?.trackId === track.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");
  const savedQ = useIsTrackSaved(track);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;

  return (
    <div className={`group flex items-center gap-3 px-2.5 py-2 transition-colors hover:bg-hover ${isCurrent ? "bg-accent/[0.04]" : ""}`}>
      <span className="w-5 shrink-0 text-center text-[11px] tabular-nums text-fog">{index + 1}</span>
      <button
        type="button"
        onClick={() => {
          if (playing) pause();
          else if (isCurrent) void resume();
          else void playMusicBatch(tracks, index, "library");
        }}
        onPointerDown={() => unlockAudio()}
        className="relative shrink-0"
        aria-label={playing ? "Pause" : `Play ${song.title}`}
      >
        <Artwork track={track} size={44} />
        <span className={`absolute inset-0 flex items-center justify-center rounded-md bg-black/40 text-white transition-opacity ${playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
          {playing ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          )}
        </span>
      </button>
      <button
        type="button"
        onClick={() => void playMusicTrackRow(track, tracks, index)}
        className="min-w-0 flex-1 text-start"
      >
        <span className={`block truncate text-[14px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>{song.title}</span>
        <span className="block truncate text-[12px] text-mist">
          {song.artist}
          {song.durationMs ? ` · ${formatDuration(song.durationMs)}` : ""}
        </span>
      </button>
      {playing ? (
        <span className="flex h-3.5 items-end gap-[2px]" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} className="w-[3px] rounded-full bg-accent" style={{ animation: `mc-eq ${0.7 + i * 0.18}s ease-in-out ${i * 0.12}s infinite`, height: "60%" }} />
          ))}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => {
          const added = addToQueue(track);
          toastInfo(added ? "Added to queue" : "Already in queue");
        }}
        aria-label={`Add ${song.title} to queue`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-ink"
        data-add-queue=""
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 6h12M4 12h12M4 18h8" /><path d="M18 9v8M14 13h8" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => void toggleSave(track, saved)}
        aria-label={saved ? localizedUi("Remove from liked songs") : localizedUi("Save to liked songs")}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${saved ? "text-accent" : "text-fog hover:bg-hover hover:text-ink"}`}
        data-like-toggle=""
      >
        <Heart filled={saved} />
      </button>
      {onShare ? (
        <button
          type="button"
          onClick={() => onShare(track)}
          aria-label={`Share ${song.title}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-ink"
          data-share-from-surface=""
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}

/** Play a row: start the album queue at that index, or the single track on its own. */
async function playMusicTrackRow(track: MusicTrack, tracks: MusicTrack[], index: number) {
  if (tracks.length > 1) {
    await playMusicBatch(tracks, index, "library");
    return;
  }
  await playMusicTrack(track, "library");
}
