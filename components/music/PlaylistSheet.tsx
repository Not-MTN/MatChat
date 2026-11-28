"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useEscapeClose } from "@/components/use-escape-close";
import React, { useRef, useState } from "react";
import { useDialogFocus } from "@/components/use-dialog-focus";
import { useTopbarHeight } from "@/components/use-topbar-height";
import {
  playMusicBatch,
  playMusicTrack,
  useIsTrackSaved,
  useToggleSave,
  useCatalogSearch,
  useCreatePlaylist,
  useAiPlaylist,
  useDeletePlaylist,
  usePlaylist,
  usePlaylistSongsOp,
  useUpdatePlaylist,
  type CatalogSong,
  type PlaylistDetail,
} from "@/lib/music/client";
import {
  addToQueue,
  pause,
  resume,
  unlockAudio,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { useQueryClient } from "@tanstack/react-query";
import { useCurrentUserId } from "@/lib/current-user";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { Artwork } from "./MiniPlayerBar";
import { MUSIC_PAGE_PAD_BOTTOM } from "./music-section";
import { songToTrack } from "@/lib/music/song-track";
import { Heart } from "./MusicSurface";

/**
 * One playlist, opened as a main-pane mode. Everyone can view + play; admins
 * additionally get: add songs (inline catalog search), remove songs, rename,
 * and delete. The origin badge is honest — "AI" only when a model actually
 * picked the songs.
 */
export function PlaylistSheet({
  playlistId,
  onBack,
  isAdmin,
}: {
  playlistId: string;
  onBack: () => void;
  isAdmin: boolean;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const currentUserId = useCurrentUserId();
  const qc = useQueryClient();
  const playlist = usePlaylist(playlistId);
  const detail: PlaylistDetail | undefined = playlist.data?.playlist;
  const isPlaylistOwner =
    !!currentUserId && detail?.origin === "user" && detail?.createdBy === currentUserId;
  const canManage = isAdmin || isPlaylistOwner;
  const canCollaborate = canManage || detail?.visibility === "collaborative";
  const player = usePlayerState();
  const songsOp = usePlaylistSongsOp();
  const updatePl = useUpdatePlaylist();
  const deletePl = useDeletePlaylist();
  const [addQ, setAddQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const songs: CatalogSong[] = detail?.songs ?? [];
  const tracks = songs.map(songToTrack);
  const currentIsFromPlaylist = tracks.some(
    (t) =>
      player.current?.provider === t.provider && player.current?.trackId === t.trackId
  );
  const shelfPlaying = currentIsFromPlaylist && player.status === "playing";

  const moveSong = (index: number, offset: number) => {
    const target = index + offset;
    if (songsOp.isPending || target < 0 || target >= songs.length) return;
    songsOp.mutate({ id: playlistId, op: "move", songId: songs[index]!.id, neighborId: songs[target]!.id, direction: offset < 0 ? "up" : "down" }, { onError: () => toastBad("Playlist changed or could not be updated. Try again.") });
  };

  const playAll = (start = 0) => {
    if (tracks.length) void playMusicBatch(tracks, start, "library");
  };

  // An in-place pane, not a modal — the docked mini player overlays it, so it
  // publishes its own bar height and pads its list down out from under it.
  const topbarRef = useTopbarHeight();

  return (
    <div className="music-root music-surface-bg flex h-full min-h-0 flex-1 flex-col" data-playlist-sheet="">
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
          <h1 className="truncate text-[16px] font-bold text-ink">{detail?.title ?? localizedUi("Playlist")}</h1>
          <p className="truncate text-[11px] text-fog">
            {detail
              ? `${detail.songCount} song${detail.songCount === 1 ? "" : "s"}${detail.origin === "ai" ? " · made by AI" : " · curated"}${detail.createdByLabel ? ` · by ${detail.createdByLabel}` : ""}`
              : "…"}
          </p>
        </div>
        {canManage && detail ? (
          <span className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                setNewTitle(detail.title);
                setRenaming(true);
              }}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
            >
              <PersianText text={"Rename"} />
            </button>
            {confirmDelete ? (
              <button
                type="button"
                onClick={() => {
                  deletePl.mutate(detail.id, {
                    onSuccess: () => {
                      toastInfo("Playlist deleted");
                      onBack();
                    },
                  });
                }}
                className="rounded-full bg-danger/15 px-2.5 py-1 text-[12px] font-bold text-danger"
              >
                <PersianText text={"Really delete"} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-danger"
              >
                <PersianText text={"Delete"} />
              </button>
            )}
          </span>
        ) : null}
      </header>

      {renaming && detail ? (
        <div className="flex items-center gap-2 border-b border-line bg-panel px-3 py-2.5">
          <input
            className="mc-input min-w-0 flex-1"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            maxLength={200}
            autoFocus
          />
          <button
            type="button"
            onClick={() => {
              if (newTitle.trim()) {
                updatePl.mutate({ id: detail.id, title: newTitle.trim() });
              }
              setRenaming(false);
            }}
            className="rounded-full bg-accent px-3 py-1.5 text-[12px] font-semibold text-white"
          >
            <PersianText text={"Save"} />
          </button>
          <button
            type="button"
            onClick={() => setRenaming(false)}
            className="rounded-full px-2.5 py-1.5 text-[12px] font-semibold text-mist"
          >
            <PersianText text={"Cancel"} />
          </button>
        </div>
      ) : null}

      <div
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
        style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: MUSIC_PAGE_PAD_BOTTOM }}
      >
        {/* Cover header */}
        <div className="mb-4 flex items-center gap-4 px-1">
          <span className="relative h-28 w-28 shrink-0 overflow-hidden rounded-2xl border border-line/60 bg-panel-2 shadow-lg">
            {detail?.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={detail.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-accent/50">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                </svg>
              </span>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[18px] font-bold leading-tight text-ink">{detail?.title}</h2>
            {detail?.description ? (
              <p className="mt-1 line-clamp-3 text-[12px] leading-snug text-mist">{detail.description}</p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {tracks.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    if (shelfPlaying) pause();
                    else if (currentIsFromPlaylist) void resume();
                    else playAll();
                  }}
                  onPointerDown={() => unlockAudio()}
                  data-play-all=""
                  className="flex min-h-11 items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-strong px-5 text-[13px] font-bold text-white shadow-lg transition-colors hover:scale-105 hover:shadow-xl active:scale-95 sm:min-h-0 sm:py-2"
                >
                  {shelfPlaying ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                  )}
                  {shelfPlaying ? "Pause" : "Play all"}
                </button>
              ) : null}
              {detail && detail.visibility !== "private" ? (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await fetch("/api/me", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ pinnedPlaylistId: detail.id }),
                      });
                      if (!res.ok) throw new Error("Failed");
                      void qc.invalidateQueries({ queryKey: ["me"] });
                      toastOk("Pinned playlist to your Discord Profile");
                    } catch {
                      toastBad("Could not pin playlist");
                    }
                  }}
                  className="rounded-full border border-line bg-panel px-3.5 py-2 text-[12px] font-semibold text-ink hover:bg-hover"
                >
                  {localizedUi("Pin to Profile")}
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {/* Songs */}
        {songs.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-mist">
            {canCollaborate ? localizedUi("Empty — search below to add the first song.") : "Nothing here yet."}
          </p>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {songs.map((s, i) => (
              <PlaylistRow
                key={s.id}
                song={s}
                index={i}
                tracks={tracks}
                isAdmin={canCollaborate}
                busy={songsOp.isPending}
                count={songs.length}
                onMove={(offset) => moveSong(i, offset)}
                onRemove={() => {
                  songsOp.mutate({ id: playlistId, op: "remove", songIds: [s.id] }, { onError: () => toastBad("Could not remove song") });
                }}
              />
            ))}
          </ul>
        )}

        {/* Owner / Collaborator / Admin: add songs */}
        {canCollaborate ? (
          <div className="mt-5" data-playlist-add="">
            <h3 className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-wide text-fog">
              <PersianText text={"Add songs"} />
            </h3>
            <input
              type="search"
              value={addQ}
              onChange={(e) => setAddQ(e.target.value)}
              dir="auto" placeholder={translateStaticLabel("Search the catalog…")}
              className="mc-input w-full"
            />
            {addQ.trim().length >= 2 && (
              <AddResults
                q={addQ}
                existingIds={new Set(songs.map((s) => s.id))}
                onAdd={(id) => {
                  songsOp.mutate(
                    { id: playlistId, op: "add", songIds: [id] },
                    { onSuccess: () => toastInfo("Added"), onError: () => toastBad("Could not add song") }
                  );
                }}
                onAddMany={(ids) => {
                  setAdding(true);
                  songsOp.mutate(
                    { id: playlistId, op: "add", songIds: ids },
                    { onSuccess: () => toastInfo(`Added ${ids.length} songs`), onError: () => toastBad("Could not add songs"), onSettled: () => setAdding(false) }
                  );
                }}
                adding={adding || songsOp.isPending}
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AddResults({
  q,
  existingIds,
  onAdd,
  onAddMany,
  adding,
}: {
  q: string;
  existingIds: Set<string>;
  onAdd: (id: string) => void;
  onAddMany: (ids: string[]) => void;
  adding: boolean;
}) {
  const localizedUi = useUiText();
  const search = useCatalogSearch(q);
  const items: CatalogSong[] = search.data?.items ?? [];
  const addable = items.filter((s) => !existingIds.has(s.id));

  if (search.isLoading) return <p className="px-1 py-4 text-[13px] text-mist"><PersianText text={"Searching…"} /></p>;
  if (items.length === 0) return <p className="px-1 py-4 text-[13px] text-mist"><PersianText text={"No matches."} /></p>;

  return (
    <div className="mt-2">
      {addable.length > 1 ? (
        <div className="mb-1.5 flex justify-end">
          <button
            type="button"
            disabled={adding}
            onClick={() => onAddMany(addable.map((s) => s.id))}
            className="rounded-full px-3 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10 disabled:opacity-50"
          >
            {adding ? localizedUi("Adding…") : `Add all · ${addable.length}`}
          </button>
        </div>
      ) : null}
      <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
        {addable.map((s) => (
          <li key={s.id} className="border-t border-line first:border-t-0">
            <button
              type="button"
              onClick={() => onAdd(s.id)}
              className="flex w-full items-center gap-2.5 px-2.5 py-2 text-start transition-colors hover:bg-hover"
            >
              <Artwork track={{ provider: "matchat", trackId: s.id, title: s.title, artist: s.artist, artworkUrl: s.artworkUrl }} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-ink">{s.title}</span>
                <span className="block truncate text-[11px] text-mist">{s.artist} · {s.album}</span>
              </span>
              <span className="shrink-0 rounded-full bg-accent/10 px-2.5 py-1 text-[11px] font-bold text-accent"><PersianText text={"Add"} /></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PlaylistRow({
  song,
  index,
  tracks,
  isAdmin,
  onRemove,
  onMove,
  busy,
  count,
}: {
  song: CatalogSong;
  index: number;
  tracks: MusicTrack[];
  isAdmin: boolean;
  onRemove: () => void;
  onMove: (offset: number) => void;
  busy: boolean;
  count: number;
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
    <div className="group flex items-center gap-3 px-2.5 py-2 transition-colors hover:bg-hover">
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
        <span className={`absolute inset-0 flex items-center justify-center rounded-md bg-black/40 text-white ${playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
          {playing ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          )}
        </span>
      </button>
      <button
        type="button"
        onClick={() => void playMusicTrack(track, "library")}
        className="min-w-0 flex-1 text-start"
      >
        <span className={`block truncate text-[14px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>{song.title}</span>
        <span className="block truncate text-[12px] text-mist">
          {song.artist}
          {song.durationMs ? ` · ${formatDuration(song.durationMs)}` : ""}
        </span>
        {song.addedBy ? (
          <span className="mt-0.5 block truncate text-[10px] text-fog" data-added-by="">
            <PersianText text={"Added by"} /> {song.addedBy}
          </span>
        ) : null}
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
      >
        <Heart filled={saved} />
      </button>
      {isAdmin ? (
        <span className="flex items-center">
        <button type="button" disabled={busy || index === 0} onClick={() => onMove(-1)} aria-label={`Move ${song.title} up in playlist`} className="h-9 w-8 rounded-full text-mist hover:bg-hover disabled:opacity-30">↑</button>
        <button type="button" disabled={busy || index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${song.title} down in playlist`} className="h-9 w-8 rounded-full text-mist hover:bg-hover disabled:opacity-30">↓</button>
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          aria-label={`Remove ${song.title} from playlist`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-danger"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
        </span>
      ) : null}
    </div>
  );
}

/* ── create playlist (manual or AI) ──────────────────────────────────────── */

const AI_PROMPTS = [
  "late night coding session",
  "sunny morning coffee",
  "gym energy",
  "rainy day chill",
  "road trip with friends",
];

/**
 * Two ways in: name it and pick songs yourself, or describe a mood and let the
 * AI (or the offline smart engine) build it from the catalog. The result
 * reports which engine ran — no fake "AI" labels.
 */
export function NewPlaylistDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (playlistId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const dialogEl = useRef<HTMLDivElement | null>(null);
  useDialogFocus(open, dialogEl);
  const [mode, setMode] = useState<"manual" | "ai">("ai");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const createPl = useCreatePlaylist();
  const aiPl = useAiPlaylist();
  const inputRef = useRef<HTMLInputElement>(null);
  useEscapeClose(open, onClose);

  // Reset-on-open via the remount key: the parent renders this dialog only when
  // open, so state starts fresh every time without a setState-in-effect.
  if (!open) return null;

  const create = async () => {
    setBusy(true);
    try {
      if (mode === "manual") {
        const { playlist } = await createPl.mutateAsync({ title: title.trim() });
        onCreated(playlist.id);
      } else {
        const { playlist, mode: engine } = await aiPl.mutateAsync(prompt.trim());
        toastInfo(engine === "ai" ? "Playlist created by AI" : "Created with the offline smart engine");
        onCreated(playlist.id);
      }
      onClose();
    } catch (err) {
      toastBad((err as Error)?.message || "Couldn't create the playlist");
    } finally {
      setBusy(false);
    }
  };

  const canGo = mode === "manual" ? title.trim().length > 0 : prompt.trim().length >= 2;

  return (
    <div className="fixed inset-0 z-[60]" data-new-playlist="">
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
        aria-label={translateStaticLabel("New playlist")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="absolute inset-x-4 top-1/2 mx-auto max-w-md -translate-y-1/2 rounded-3xl border border-line bg-pop p-5 shadow-modal"
      >
        <h2 className="text-[15px] font-bold text-ink"><PersianText text={"New playlist"} /></h2>

        <div className="mt-3 flex gap-1.5">
          {(
            [
              ["ai", "Build with AI"],
              ["manual", "Start empty"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                mode === id ? "bg-accent text-white" : "bg-inset text-mist hover:bg-hover hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "ai" ? (
          <div className="mt-3.5">
            <label className="mb-1 block text-[12px] font-semibold text-mist" htmlFor="ai-prompt">
              <PersianText text={"Describe the mood or occasion"} />
            </label>
            <input
              id="ai-prompt"
              ref={inputRef}
              className="mc-input w-full"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. late night coding session"
              maxLength={300}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canGo && !busy) void create();
              }}
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {AI_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPrompt(p)}
                  className="rounded-full border border-line bg-panel px-2.5 py-1 text-[11px] font-medium text-mist transition-colors hover:bg-hover hover:text-ink"
                >
                  {p}
                </button>
              ))}
            </div>
            <p className="mt-2.5 text-[11px] leading-snug text-fog">
              Picks from your catalog only. With <code className="rounded bg-inset px-1">OPENAI_API_KEY</code> set it
              uses the model; otherwise the offline smart engine does it — the playlist says which.
            </p>
          </div>
        ) : (
          <div className="mt-3.5">
            <label className="mb-1 block text-[12px] font-semibold text-mist" htmlFor="pl-title">
              <PersianText text={"Playlist name"} />
            </label>
            <input
              id="pl-title"
              ref={inputRef}
              className="mc-input w-full"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Friday night"
              maxLength={200}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canGo && !busy) void create();
              }}
            />
            <p className="mt-2.5 text-[11px] text-fog"><PersianText text={"You can add songs right after creating it."} /></p>
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-3 py-1.5 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
          >
            <PersianText text={"Cancel"} />
          </button>
          <button
            type="button"
            disabled={!canGo || busy}
            onClick={() => void create()}
            className="rounded-full bg-accent px-4 py-1.5 text-[12px] font-bold text-white transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
          >
            {busy ? (mode === "ai" ? localizedUi("Thinking…") : "Creating…") : mode === "ai" ? localizedUi("Create with AI") : localizedUi("Create")}
          </button>
        </div>
      </div>
    </div>
  );
}
