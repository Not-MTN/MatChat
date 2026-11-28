"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useT } from "@/lib/i18n";
import { toastInfo, toastOk } from "@/lib/ui-toast";
import {
  playMusicBatch,
  playMusicTrack,
  useCatalogBrowse,
  useGroupMixtapes,
  useHeavyRotation,
  useIsTrackSaved,
  useToggleSave,
} from "@/lib/music/client";
import { songToTrack } from "@/lib/music/song-track";
import { pause, unlockAudio, usePlayerState, type MusicTrack } from "@/lib/player";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { Artwork } from "./MiniPlayerBar";
import { HScroll, SHELF_TILE_W } from "./HScroll";
import { oneFromEachAlbum } from "@/lib/music/shelf";
import {
  CassetteTapeIcon,
  FlameDropIcon,
  MoodGlyph,
  SlidersFxIcon,
  VinylDiscIcon,
} from "@/components/ui/AppIcons";

const MOOD_FILTERS = [
  { id: "all", label: "All Vibes" },
  { id: "Chill", label: "Chill" },
  { id: "Late Night", label: "Late Night" },
  { id: "Workout", label: "Workout" },
  { id: "Focus", label: "Focus" },
  { id: "Hype", label: "Hype" },
  { id: "Dreamy", label: "Dreamy" },
  { id: "bpm_fast", label: "120+ BPM" },
  { id: "bpm_lofi", label: "<95 BPM" },
] as const;

/* ── #10 Auto BPM, Key & Mood Filter Shelf ───────────────────────────────── */

export function MoodBpmFilterShelf({
  onShare,
}: {
  onShare?: (track: MusicTrack) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<string>("all");
  const catalog = useCatalogBrowse(true);
  const songs = useMemo(() => catalog.data?.items ?? [], [catalog.data?.items]);

  const enriched = useMemo(
    () =>
      songs.map((s) => {
        return {
          song: s,
          track: songToTrack(s),
          bpm: s.bpm ?? null,
          musicalKey: s.musicalKey?.trim() || null,
          mood: s.mood?.trim() || null,
        };
      }),
    [songs]
  );

  const filtered = useMemo(() => {
    if (filter === "all") return enriched.slice(0, 14);
    if (filter === "bpm_fast") return enriched.filter((x) => x.bpm !== null && x.bpm >= 120);
    if (filter === "bpm_lofi") return enriched.filter((x) => x.bpm !== null && x.bpm < 95);
    return enriched.filter((x) => x.mood?.toLowerCase() === filter.toLowerCase());
  }, [enriched, filter]);

  // What the row shows: one cover per album. The queue stays `filtered`.
  const shown = useMemo(() => oneFromEachAlbum(filtered, (x) => x.track).slice(0, 14), [filtered]);

  const moodMixes = useMemo(() => MOOD_FILTERS.filter((f) => f.id !== "all" && !f.id.startsWith("bpm_"))
    .map((f) => ({ ...f, tracks: enriched.filter((item) => item.mood?.toLowerCase() === f.id.toLowerCase()).map((item) => item.track) }))
    .filter((mix) => mix.tracks.length > 0), [enriched]);

  if (songs.length === 0) return null;

  return (
    <section className="mt-5 px-4" data-mood-bpm-shelf="">
      {moodMixes.length > 0 && <section className="mb-5" aria-label={t("Mood mixes")} data-mood-mixes="">
        <h3 className="text-[16px] font-bold text-ink">{t("Mood mixes")}</h3>
        <HScroll label={t("Mood mixes")} className="-mx-4 gap-3 px-4 pb-3 pt-2">
          {moodMixes.map((mix) => <button key={mix.id} type="button" onPointerDown={() => unlockAudio()}
            onClick={() => void playMusicBatch(mix.tracks, 0, "library")}
            aria-label={`${t("Play")} ${t(mix.label)} · ${mix.tracks.length}`}
            className={`music-tile-hover ${SHELF_TILE_W} shrink-0 rounded-xl text-start`}>
            <Artwork track={mix.tracks[0]} size={160} className="!aspect-square !h-auto !w-full !rounded-xl border border-line/40" />
            <span className="mt-1.5 block truncate text-[13px] font-semibold text-ink">{t(mix.label)}</span>
            <span className="block truncate text-[11px] text-mist">{mix.tracks.length} {t("songs")}</span>
          </button>)}
        </HScroll>
      </section>}
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div>
          <h3 className="inline-flex items-center gap-2 text-[16px] font-extrabold tracking-tight text-ink">
            <SlidersFxIcon size={16} className="text-accent" />
            <span>{t("Vibe & tempo")}</span>
          </h3>
          <p className="text-[11px] text-fog">
            {t("Browse songs with catalogued mood and tempo tags.")}
          </p>
        </div>
        {filtered.length > 0 && (
          <button
            type="button"
            onPointerDown={() => unlockAudio()}
            onClick={() =>
              void playMusicBatch(
                filtered.map((f) => f.track),
                0,
                "library"
              )
            }
            className="rounded-full bg-accent/15 px-3 py-1 text-xs font-bold text-accent hover:bg-accent/25"
          >
            Play {filtered.length}
          </button>
        )}
      </div>

      {/* Filter Pills */}
      <div className="mb-1">
      <HScroll arrows={false} label={t("Vibe & tempo")} className="gap-1.5">
        {MOOD_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            aria-pressed={filter === f.id}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition ${
              filter === f.id
                ? "border-accent bg-accent text-white shadow"
                : "border-line/60 bg-panel text-mist hover:text-ink"
            }`}
          >
            <MoodGlyph mood={f.id} size={13} />
            <span>{f.label}</span>
          </button>
        ))}
      </HScroll>
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-xl border border-line/50 bg-panel/60 p-4 text-center text-xs text-fog">
          No catalog songs match this vibe filter yet.
        </p>
      ) : (
        <HScroll label={t("Vibe & tempo")} className="-mx-4 gap-3 px-4 pb-3 pt-2">
          {shown.map((item) => (
            <div
              key={item.track.trackId}
              className={`group relative ${SHELF_TILE_W} shrink-0`}
              data-vibe-tile=""
            >
              <button
                type="button"
                onPointerDown={() => unlockAudio()}
                onClick={() =>
                  void playMusicBatch(
                    filtered.map((f) => f.track),
                    filtered.indexOf(item),
                    "library"
                  )
                }
                className="music-tile-hover block w-full rounded-xl text-start"
              >
                <span className="relative block">
                  <Artwork track={item.track} size={160} className="!aspect-square !h-auto !w-full !rounded-xl border border-line/40" />
                  {(item.bpm !== null || item.musicalKey) && <span className="absolute start-1.5 bottom-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                    {[item.bpm !== null ? `${item.bpm} BPM` : null, item.musicalKey].filter(Boolean).join(" · ")}
                  </span>}
                </span>
                <span className="mt-1.5 block truncate text-[13px] font-semibold text-ink">
                  {item.track.title}
                </span>
                <span className="block truncate text-[11px] text-mist">
                  {item.mood ? `${item.track.artist} · ${item.mood}` : item.track.artist}
                </span>
              </button>
              {/* Share is a secondary action: it waits on the cover until the
                  card is hovered or focused. Touch has no hover, so there it is
                  simply always shown. */}
              {onShare && (
                <button
                  type="button"
                  onClick={() => onShare(item.track)}
                  aria-label={`${t("Share")} ${item.track.title}`}
                  title={t("Share")}
                  data-vibe-share=""
                  className="absolute end-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-white opacity-0 shadow-md transition-opacity duration-150 hover:bg-accent focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <ShareGlyph />
                </button>
              )}
            </div>
          ))}
        </HScroll>
      )}
    </section>
  );
}

/* ── #15 Contacts' Heavy Rotation Shelf ──────────────────────────────────── */

export function HeavyRotationShelf() {
  const { data } = useHeavyRotation(true);
  const items = data?.items ?? [];
  if (items.length === 0) return null;

  return (
    <section className="mt-5 px-4" data-heavy-rotation-shelf="">
      <div className="mb-0.5 flex items-center justify-between">
        <div>
          <h3 className="inline-flex items-center gap-2 text-[16px] font-extrabold tracking-tight text-ink">
            <FlameDropIcon size={17} className="text-amber-400" />
            <span>Contacts&apos; Heavy Rotation</span>
          </h3>
          <p className="text-[11px] text-fog">
            What your friends have had on repeat over the past 7 days
          </p>
        </div>
        <button
          type="button"
          onPointerDown={() => unlockAudio()}
          onClick={() =>
            void playMusicBatch(
              items.map((x) => x.track),
              0,
              "search"
            )
          }
          className="rounded-full bg-accent/15 px-3 py-1 text-xs font-bold text-accent hover:bg-accent/25"
        >
          Play All
        </button>
      </div>
      <HScroll label="Heavy rotation" className="-mx-4 gap-3 px-4 pb-3 pt-2">
        {items.map((item, idx) => (
          <button
            key={`${item.contact.id}:${item.track.trackId}`}
            type="button"
            onPointerDown={() => unlockAudio()}
            onClick={() =>
              void playMusicBatch(
                items.map((x) => x.track),
                idx,
                "search"
              )
            }
            className="flex w-60 shrink-0 items-center gap-3 rounded-2xl border border-line/55 bg-panel p-3 text-start transition hover:border-accent/50 hover:bg-panel-2"
          >
            <Artwork track={item.track} size={56} className="!rounded-xl" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <Avatar
                  label={item.contact.name}
                  src={item.contact.image}
                  size={18}
                />
                <span className="truncate text-[11px] font-bold text-amber-300">
                  {item.contact.name} · {item.playsLast7d}×
                </span>
              </div>
              <p className="mt-0.5 truncate text-[13px] font-bold text-ink">
                {item.track.title}
              </p>
              <p className="truncate text-[11px] text-mist">{item.track.artist}</p>
            </div>
          </button>
        ))}
      </HScroll>
    </section>
  );
}

/* ── #12 Auto-Collected Group Mixtape Playlists Shelf ────────────────────── */

export function GroupMixtapesShelf() {
  const { data } = useGroupMixtapes(true);
  const groups = data?.groups ?? [];
  if (groups.length === 0) return null;

  return (
    <section className="mt-5 px-4" data-group-mixtapes-shelf="">
      <div className="mb-0.5">
        <h3 className="inline-flex items-center gap-2 text-[16px] font-extrabold tracking-tight text-ink">
          <CassetteTapeIcon size={17} className="text-fuchsia-300" />
          <span>Group Chat Mixtapes</span>
        </h3>
        <p className="text-[11px] text-fog">
          Every song shared in your group chats, auto-collected into playable mixtapes
        </p>
      </div>
      <HScroll label="Group mixtapes" className="-mx-4 gap-3 px-4 pb-3 pt-2">
        {groups.map((g) => (
          <button
            key={g.chatId}
            type="button"
            onPointerDown={() => unlockAudio()}
            onClick={() => void playMusicBatch(g.tracks, 0, "chat")}
            className="flex w-64 shrink-0 flex-col gap-2 rounded-2xl border border-fuchsia-400/30 bg-gradient-to-br from-fuchsia-500/10 via-panel to-indigo-500/10 p-3.5 text-start transition hover:border-fuchsia-400/60"
          >
            <div className="flex items-center gap-2.5">
              <Avatar label={g.title} src={g.image} size={40} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-extrabold text-ink">{g.title}</p>
                <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-fuchsia-300">
                  <CassetteTapeIcon size={12} />
                  <span>{g.trackCount} {g.trackCount === 1 ? "shared song" : "shared songs"}</span>
                </p>
              </div>
            </div>
            <div className="space-y-0.5 border-t border-line/50 pt-2 text-[11px] text-mist">
              {g.tracks.slice(0, 2).map((tr) => (
                <div key={tr.trackId} className="truncate">
                  ♪ {tr.title} — <span className="text-fog">{tr.artist}</span>
                </div>
              ))}
            </div>
          </button>
        ))}
      </HScroll>
    </section>
  );
}

function ShareGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v14" />
    </svg>
  );
}

/* ── #9 Crate-Digging ("Hook Feed") 20-Second Chorus Discovery Modal ─────── */

export function CrateDiggingModal({
  open,
  onClose,
  onShare,
}: {
  open: boolean;
  onClose: () => void;
  onShare: (track: MusicTrack) => void;
}) {
  const catalog = useCatalogBrowse(open);
  const songs = useMemo(() => catalog.data?.items ?? [], [catalog.data?.items]);
  const [idx, setIdx] = useState(0);
  const player = usePlayerState();

  const currentSong = songs[idx] ?? null;
  const currentTrack = useMemo(
    () => (currentSong ? songToTrack(currentSong) : null),
    [currentSong]
  );
  const savedQuery = useIsTrackSaved(currentTrack);
  const toggleSave = useToggleSave();

  // Auto-play the 20-second Chorus Drop whenever the Crate-Digging card changes!
  useEffect(() => {
    if (!open || !currentTrack) return;
    const dropStart = currentTrack.chorusStartMs ?? 30_000;
    void playMusicTrack(currentTrack, "search", {
      startMs: dropStart,
      endMs: dropStart + 20_000,
    });
  }, [open, idx, currentTrack]);

  if (!open) return null;

  return (
    <Modal open={open} onClose={onClose} size="md" abovePlayer>
      <div className="music-root flex flex-col gap-4 p-5" data-crate-digging-modal="">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="inline-flex items-center gap-2 text-[16px] font-extrabold text-ink">
              <VinylDiscIcon size={17} className="text-amber-300" />
              <span>Crate-Digging Hook Feed</span>
            </h2>
            <p className="text-[11px] text-fog">
              20-second chorus drops · swipe or tap Next Hook to dig through the crates
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              pause();
              onClose();
            }}
            className="rounded-full border border-line px-3 py-1 text-xs font-semibold text-mist hover:text-ink"
          >
            Close
          </button>
        </div>

        {!currentTrack ? (
          <p className="py-12 text-center text-sm text-fog">
            No catalog tracks available to dig yet.
          </p>
        ) : (
          <div className="flex flex-col items-center rounded-3xl border border-line bg-inset/40 p-5 text-center">
            <div className="relative">
              <Artwork
                track={currentTrack}
                size={210}
                className="!h-52 !w-52 !rounded-2xl shadow-2xl"
              />
              <span className="absolute start-2 top-2 inline-flex items-center gap-1 rounded-full bg-amber-500/90 px-2.5 py-0.5 text-[10px] font-extrabold text-black">
                <FlameDropIcon size={11} />
                <span>20s CHORUS HOOK</span>
              </span>
              <span className="absolute end-2 bottom-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-bold text-white">
                {idx + 1} / {songs.length}
              </span>
            </div>

            <h3 className="mt-4 max-w-full truncate text-lg font-extrabold text-ink">
              {currentTrack.title}
            </h3>
            <p className="max-w-full truncate text-sm text-mist">
              {currentTrack.artist}
            </p>

            <div className="mt-2 flex flex-wrap justify-center gap-1.5 text-[10px] font-bold">
              {currentTrack.bpm && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                  {currentTrack.bpm} BPM
                </span>
              )}
              {currentTrack.musicalKey && (
                <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-indigo-300">
                  Key {currentTrack.musicalKey}
                </span>
              )}
              {currentTrack.mood && (
                <span className="rounded-full bg-fuchsia-500/15 px-2 py-0.5 text-fuchsia-300">
                  {currentTrack.mood}
                </span>
              )}
            </div>

            {/* Waveform Preview */}
            {currentTrack.waveformPeaks && currentTrack.waveformPeaks.length > 0 && (
              <div className="mt-3 flex h-8 w-full max-w-xs items-end gap-[2px]">
                {currentTrack.waveformPeaks.slice(0, 36).map((p, i) => (
                  <span
                    key={i}
                    style={{ height: `${Math.max(18, Math.round(p * 100))}%` }}
                    className={`flex-1 rounded-full ${
                      player.status === "playing" ? "bg-amber-400/80" : "bg-mist/35"
                    }`}
                  />
                ))}
              </div>
            )}

            {/* Crate Actions */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => setIdx((i) => Math.max(0, i - 1))}
                className="rounded-full border border-line bg-panel px-3.5 py-2 text-xs font-bold text-mist hover:text-ink disabled:opacity-40"
              >
                ← Prev
              </button>
              <button
                type="button"
                onClick={() => {
                  void toggleSave(currentTrack, !!savedQuery.data?.saved);
                  toastOk(
                    savedQuery.data?.saved ? "Removed from Liked" : "Saved to Liked Songs!"
                  );
                }}
                className={`rounded-full border px-4 py-2 text-xs font-extrabold transition ${
                  savedQuery.data?.saved
                    ? "border-rose-400 bg-rose-500/20 text-rose-300"
                    : "border-line bg-panel text-ink hover:border-rose-400/50"
                }`}
              >
                {savedQuery.data?.saved ? "♥ Saved" : "♡ Like"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void playMusicTrack(currentTrack, "search", null);
                  toastInfo("Playing full track");
                }}
                className="rounded-full border border-accent/50 bg-accent/15 px-3.5 py-2 text-xs font-bold text-accent hover:bg-accent/25"
              >
                ▶ Full Song
              </button>
              <button
                type="button"
                onClick={() => onShare(currentTrack)}
                className="rounded-full border border-line bg-panel px-3.5 py-2 text-xs font-bold text-mist hover:text-ink"
              >
                Share
              </button>
              <button
                type="button"
                onClick={() => setIdx((i) => (i + 1) % Math.max(1, songs.length))}
                className="rounded-full bg-amber-500 px-4 py-2 text-xs font-extrabold text-black hover:brightness-105"
              >
                Next Hook →
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
