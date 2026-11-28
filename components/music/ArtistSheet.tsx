"use client";

import React from "react";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { useFormat, useT } from "@/lib/i18n";
import { songToTrack } from "@/lib/music/song-track";
import {
  playMusicBatch,
  playMusicTrack,
  startSmartRadio,
  useArtistProfile,
} from "@/lib/music/client";
import { Artwork } from "./MiniPlayerBar";
import { HScroll } from "./HScroll";

export function ArtistSheet({
  artistName,
  onClose,
  onSelectArtist,
}: {
  artistName: string | null;
  onClose: () => void;
  onSelectArtist?: (artist: string) => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const { data, isLoading } = useArtistProfile(artistName);

  if (!artistName) return null;
  const profile = data?.artist;

  return (
    <Modal
      open={!!artistName}
      onClose={onClose}
      label={profile?.artist ?? artistName}
      abovePlayer
      size="lg"
    >
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="truncate text-base font-bold text-ink">
            {profile?.artist ?? artistName}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
      {isLoading ? (
        <div className="py-12 text-center text-sm text-fog">
          {t("Loading artist profile…")}
        </div>
      ) : !profile ? (
        <div className="space-y-3 py-8 text-center">
          <p className="text-sm text-mist">
            {t("No catalog discography found yet for this artist.")}
          </p>
          <button
            type="button"
            onClick={() => {
              void startSmartRadio({ artist: artistName }).then((ok) => {
                if (ok) {
                  toastOk(`${artistName} Radio started`);
                  onClose();
                } else {
                  toastBad("No radio tracks available yet");
                }
              });
            }}
            className="rounded-full bg-accent px-4 py-2 text-xs font-bold text-white"
          >
            {t("Start Artist Radio")}
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Hero Header */}
          <div className="relative flex flex-col gap-4 overflow-hidden rounded-2xl border border-line bg-inset/60 p-4 sm:flex-row sm:items-center">
            {profile.heroArtworkUrl ? (
              <Artwork
                track={{
                  provider: "matchat",
                  trackId: `artist:${profile.artist}`,
                  title: profile.artist,
                  artist: profile.artist,
                  artworkUrl: profile.heroArtworkUrl,
                }}
                size={96}
                className="rounded-2xl shadow-lg"
              />
            ) : (
              <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-2xl bg-accent/20 text-2xl font-black text-accent">
                {profile.artist.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-bold uppercase tracking-widest text-accent">
                {t("Verified Artist")}
              </div>
              <h2 className="truncate text-2xl font-black text-ink">{profile.artist}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-mist">
                <span>
                  {profile.totalSongs} {t("songs")}
                </span>
                <span>·</span>
                <span>
                  {fmt.number(profile.totalPlays)} {t("plays")}
                </span>
                {profile.genres.map((g) => (
                  <span
                    key={g}
                    className="rounded-full border border-line bg-panel px-2 py-0.5 text-[10px] font-semibold text-ink"
                  >
                    {g}
                  </span>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const tracks = profile.topSongs.map(songToTrack);
                    void playMusicBatch(tracks, 0, "library");
                  }}
                  className="rounded-full bg-accent px-4 py-1.5 text-xs font-bold text-white hover:opacity-95"
                >
                  {t("Play Top Songs")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void startSmartRadio({
                      artist: profile.artist,
                      genre: profile.genres[0],
                    }).then((ok) => {
                      if (ok) toastOk(`${profile.artist} Radio started`);
                    });
                  }}
                  className="rounded-full border border-line bg-panel px-4 py-1.5 text-xs font-bold text-ink hover:bg-hover"
                >
                  {t("Start Artist Radio")}
                </button>
              </div>
            </div>
          </div>

          {/* Popular Tracks */}
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
              {t("Top Songs")}
            </h3>
            <div className="divide-y divide-line/60 rounded-2xl border border-line bg-inset/30">
              {profile.topSongs.slice(0, 8).map((song, idx) => (
                <button
                  key={song.id}
                  type="button"
                  onClick={() => void playMusicTrack(songToTrack(song), "library")}
                  className="flex w-full items-center gap-3 px-3.5 py-2.5 text-start hover:bg-hover"
                >
                  <span className="w-5 text-center font-mono text-xs text-fog">
                    {idx + 1}
                  </span>
                  <Artwork track={songToTrack(song)} size={40} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink">
                      {song.title}
                    </div>
                    <div className="truncate text-xs text-mist">{song.album}</div>
                  </div>
                  <span className="text-xs text-fog">
                    {fmt.number(song.plays)} {t("plays")}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Albums */}
          {profile.albums.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                {t("Discography")}
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {profile.albums.map((alb) => (
                  <button
                    key={alb.title}
                    type="button"
                    onClick={() =>
                      void playMusicBatch(alb.songs.map(songToTrack), 0, "library")
                    }
                    className="group flex flex-col items-start rounded-2xl border border-line bg-inset/30 p-2.5 text-start transition hover:bg-hover"
                  >
                    <Artwork
                      track={{
                        provider: "matchat",
                        trackId: `alb:${alb.title}`,
                        title: alb.title,
                        artist: profile.artist,
                        artworkUrl: alb.artworkUrl,
                      }}
                      size={120}
                      className="w-full rounded-xl shadow"
                    />
                    <div className="mt-2 w-full truncate text-xs font-bold text-ink">
                      {alb.title}
                    </div>
                    <div className="text-[11px] text-fog">
                      {alb.year ? `${alb.year} · ` : ""}
                      {alb.songs.length} {t("tracks")}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Related Artists */}
          {profile.relatedArtists.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                {t("Fans Also Like")}
              </h3>
              <HScroll label={t("Fans Also Like")} className="gap-2.5 pb-1">
                {profile.relatedArtists.map((rel) => (
                  <button
                    key={rel.artist}
                    type="button"
                    onClick={() => onSelectArtist?.(rel.artist)}
                    className="flex w-28 shrink-0 flex-col items-center rounded-2xl border border-line bg-inset/30 p-2.5 text-center hover:bg-hover"
                  >
                    <Artwork
                      track={{
                        provider: "matchat",
                        trackId: `rel:${rel.artist}`,
                        title: rel.artist,
                        artist: rel.artist,
                        artworkUrl: rel.artworkUrl,
                      }}
                      size={64}
                      className="rounded-full shadow"
                    />
                    <span className="mt-2 w-full truncate text-xs font-bold text-ink">
                      {rel.artist}
                    </span>
                    <span className="text-[10px] text-fog">
                      {rel.genre || `${rel.songCount} songs`}
                    </span>
                  </button>
                ))}
              </HScroll>
            </div>
          )}
        </div>
      )}
      </div>
    </Modal>
  );
}
