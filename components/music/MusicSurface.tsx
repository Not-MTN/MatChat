"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { useOverlayBack } from "@/components/use-back-navigation";
import {
  playMusicBatch,
  playMusicTrack,
  useHistoryRecorder,
  useIsTrackSaved,
  useMusicAccess,
  useCatalogSearch,
  useCatalogBrowse,
  usePlayHistory,
  usePlaylists,
  useRecommendations,
  useSavedTracks,
  useToggleSave,
  type CatalogSong,
  type PlaylistSummary,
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
import { toast } from "sonner";
import { formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";
import { ArrowBack } from "@/components/chat/icons";
import { ShareTrackToChat } from "./ShareTrackToChat";
import { AdminMusicSheet } from "./AdminMusicSheet";
import { StaffPanel } from "@/components/admin/StaffPanel";
import { NewPlaylistDialog, PlaylistSheet } from "./PlaylistSheet";
import { AlbumSheet, type AlbumView } from "./AlbumSheet";
import { useCurrentUserId } from "@/lib/current-user";

/**
 * Music — a mode of the main pane, not a route.
 *
 * The catalog is OURS: platform admins upload songs with real metadata, curate
 * playlists, and the AI builds mixes from what exists. Three tabs:
 *   • Home    — greeting, Liked Songs hero, "Jump back in", "Made for you", playlists
 *   • Search  — the local catalog (title / artist / album / genre)
 *   • Library — all songs, playlists, liked songs, recently played
 *
 * Playback goes through the global player; leaving this surface never stops
 * the music.
 */
type Tab = "home" | "search" | "library";

/**
 * Whether the browser reports a connection. Backed by useSyncExternalStore so
 * the window's `online`/`offline` events — not a poll — keep the value honest,
 * with a stable server snapshot (`true`) that never disagrees with hydration.
 */
function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("online", onChange);
      window.addEventListener("offline", onChange);
      return () => {
        window.removeEventListener("online", onChange);
        window.removeEventListener("offline", onChange);
      };
    },
    () => navigator.onLine,
    () => true
  );
}

export function MusicSurface({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("home");
  const [shareTrack, setShareTrack] = useState<MusicTrack | null>(null);
  const [openPlaylistId, setOpenPlaylistId] = useState<string | null>(null);
  const [openAlbum, setOpenAlbum] = useState<AlbumView | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [newPlOpen, setNewPlOpen] = useState(false);
  const currentUserId = useCurrentUserId();
  const online = useOnline();

  useHistoryRecorder();

  const access = useMusicAccess();
  const isAdmin = !!access.data?.admin;
  /**
   * Who may open the staff panel from here. Read off the capability list the
   * access endpoint returns (which is derived from the same table the routes
   * enforce) rather than from a role string, so this button and the API behind it
   * cannot disagree about what "admin" means.
   */
  const maySeeStaff = !!access.data?.capabilities.includes("staff.read");
  const [staffOpen, setStaffOpen] = useState(false);

  // Above the PlaylistSheet early return, on purpose: hooks cannot be
  // conditional. This surface's bar is taller than the chat header's and grows
  // with its tab row, so the docked mini player reads the real height.
  const topbarRef = useTopbarHeight();

  // Back closes the playlist / album / admin sheet instead of leaving the app.
  // Above the early return with the rest of the hooks — they cannot be conditional.
  const closePlaylist = useCallback(() => setOpenPlaylistId(null), []);
  const closeAlbum = useCallback(() => setOpenAlbum(null), []);
  const closeAdmin = useCallback(() => setAdminOpen(false), []);
  useOverlayBack(!!openPlaylistId, closePlaylist);
  useOverlayBack(!!openAlbum, closeAlbum);
  useOverlayBack(adminOpen, closeAdmin);

  if (openPlaylistId) {
    return (
      <PlaylistSheet
        playlistId={openPlaylistId}
        onBack={() => setOpenPlaylistId(null)}
        isAdmin={isAdmin}
      />
    );
  }

  if (openAlbum) {
    return (
      <AlbumSheet
        album={openAlbum}
        onBack={() => setOpenAlbum(null)}
        onShare={setShareTrack}
      />
    );
  }

  return (
    <div className="music-surface-bg flex h-full min-h-0 flex-1 flex-col" data-music-surface="">
      <header
        ref={topbarRef}
        className="shrink-0 border-b border-line/60 bg-panel/70 px-3 pb-0 pt-2.5 backdrop-blur-2xl"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-all hover:bg-hover hover:text-ink active:scale-95"
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[16px] font-bold leading-tight">
              <span className="bg-gradient-to-r from-accent to-[#a855f7] bg-clip-text text-transparent">Music</span>
            </h1>
            <p className="truncate text-[11px] text-fog">
              {access.data
                ? `${access.data.counts.songs} song${access.data.counts.songs === 1 ? "" : "s"} · ${access.data.counts.playlists} playlist${access.data.counts.playlists === 1 ? "" : "s"}${access.data.ai.configured ? " · AI on" : ""}`
                : "Your library"}
            </p>
          </div>
          {maySeeStaff ? (
            <button
              type="button"
              onClick={() => setStaffOpen(true)}
              data-music-staff-button=""
              className="flex h-8 items-center gap-1 rounded-full bg-inset px-3 text-[12px] font-bold text-mist transition-all hover:bg-hover hover:text-ink active:scale-95"
            >
              <ShieldGlyph />
              Team
            </button>
          ) : null}
          {isAdmin ? (
            <button
              type="button"
              onClick={() => setAdminOpen(true)}
              data-admin-music-button=""
              className="flex h-8 items-center gap-1 rounded-full bg-gradient-to-r from-accent to-accent-strong px-3 text-[12px] font-bold text-white shadow-md transition-all hover:shadow-lg hover:scale-105 active:scale-95"
            >
              <PlusGlyph />
              Manage
            </button>
          ) : null}
        </div>
        <TabBar tab={tab} onChange={setTab} />
      </header>

      <OfflineHint offline={!online} />

      {tab === "home" ? (
        <HomeTab
          isAdmin={isAdmin}
          onSearch={() => setTab("search")}
          onOpenPlaylist={(id) => setOpenPlaylistId(id)}
          onNewPlaylist={() => setNewPlOpen(true)}
        />
      ) : tab === "search" ? (
        <SearchTab onShare={setShareTrack} />
      ) : (
        <LibraryTab
          isAdmin={isAdmin}
          onShare={setShareTrack}
          onOpenPlaylist={(id) => setOpenPlaylistId(id)}
          onOpenAlbum={(a) => setOpenAlbum(a)}
          onNewPlaylist={() => setNewPlOpen(true)}
        />
      )}

      <ShareTrackToChat
        open={!!shareTrack}
        track={shareTrack}
        onClose={() => setShareTrack(null)}
        currentUserId={currentUserId}
      />
      <AdminMusicSheet open={adminOpen} onClose={closeAdmin} />
      {/*
        Team management lives here as well as in the app menu because this is where
        the question gets asked: an admin looking at the catalog, wondering who else
        may add to it. Same component, so the two entry points cannot drift.
      */}
      <StaffPanel open={staffOpen} onClose={() => setStaffOpen(false)} />
      <NewPlaylistDialog
        open={newPlOpen}
        onClose={() => setNewPlOpen(false)}
        onCreated={(id) => setOpenPlaylistId(id)}
      />
    </div>
  );
}

/* ── tabs ─────────────────────────────────────────────────────────────────── */

function TabBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const tabs: [Tab, string, React.ReactNode][] = [
    ["home", "Home", <HomeIcon key="h" />],
    ["search", "Search", <SearchIcon key="s" />],
    ["library", "Library", <LibraryIcon key="l" />]
  ];
  return (
    <div className="mt-2 flex gap-1 rounded-xl bg-inset/50 p-1" role="tablist" aria-label="Music sections">
      {tabs.map(([id, label, icon]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => onChange(id)}
          className={`relative flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-all touch-manipulation ${
            tab === id
              ? "bg-panel text-ink shadow-sm"
              : "text-mist hover:text-ink"
          }`}
          data-music-tab={id}
        >
          <span className={`transition-colors ${tab === id ? "text-accent" : ""}`}>{icon}</span>
          {label}
        </button>
      ))}
    </div>
  );
}

function HomeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <polyline points="9 22 9 12 15 12 15 22" />
    </svg>
  );
}
function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <path d="M21 21l-4.35-4.35" />
    </svg>
  );
}
function LibraryIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

/* ── Home ─────────────────────────────────────────────────────────────────── */

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Night owl session";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function HomeTab({
  isAdmin,
  onSearch,
  onOpenPlaylist,
  onNewPlaylist,
}: {
  isAdmin: boolean;
  onSearch: () => void;
  onOpenPlaylist: (id: string) => void;
  onNewPlaylist: () => void;
}) {
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const recommend = useRecommendations();
  const playlists = usePlaylists();

  const liked = (saved.data?.items ?? []).map((r) => r.track);
  const recent = dedupe((history.data?.items ?? []).map((r) => r.track));
  const pls = playlists.data?.items ?? [];
  const mixMode = recommend.data?.mode;

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: "6rem" }}
    >
      <div className="px-4 pt-4">
        <h2 className="text-[22px] font-bold leading-tight text-ink">{greeting()}</h2>
        <p className="mt-0.5 text-[13px] text-mist">Your catalog, your mixes.</p>
      </div>

      {/* Quick cards */}
      <div className="mt-4 grid grid-cols-2 gap-2 px-4">
        <LikedHero liked={liked} loading={saved.isLoading} />
        <RecentHero recent={recent} loading={history.isLoading} onSearch={onSearch} />
      </div>

      <Shelf
        title="Jump back in"
        loading={history.isLoading}
        count={recent.length}
        onPlayAll={() => playMusicBatch(recent, 0, "library")}
        empty={
          <EmptyHint
            icon={<CompassGlyph />}
            text="Nothing played yet. Search a song and press play — it lands here."
            action={{ label: "Find music", onClick: onSearch }}
          />
        }
      >
        {recent.map((t, i) => (
          <CardTile key={`${t.provider}:${t.trackId}`} track={t} queue={recent} index={i} source="library" />
        ))}
      </Shelf>

      <Shelf
        title="Made for you"
        badge={mixMode === "ai" ? "AI" : mixMode === "smart" ? "Smart" : undefined}
        loading={recommend.isLoading}
        count={recommend.data?.items.length ?? 0}
        onPlayAll={() => {
          const items = recommend.data?.items ?? [];
          if (items.length) void playMusicBatch(items.map((r) => r.track), 0, "search");
        }}
        empty={
          <EmptyHint icon={<SparkGlyph />} text="Play or like a few songs and your mix appears here." />
        }
      >
        {(recommend.data?.items ?? []).map((r) => (
          <CardTile
            key={`${r.track.provider}:${r.track.trackId}`}
            track={r.track}
            queue={(recommend.data?.items ?? []).map((x) => x.track)}
            source="search"
            caption={r.reason}
          />
        ))}
      </Shelf>

      <Shelf
        title="Playlists"
        loading={playlists.isLoading}
        count={pls.length}
        action={
          isAdmin ? { label: "New", onClick: onNewPlaylist } : undefined
        }
        empty={
          <EmptyHint
            icon={<ListGlyph />}
            text={isAdmin ? "Create the first playlist — by hand or with AI." : "No playlists yet."}
            action={isAdmin ? { label: "New playlist", onClick: onNewPlaylist } : undefined}
          />
        }
      >
        {pls.map((p) => (
          <PlaylistTile key={p.id} playlist={p} onOpen={() => onOpenPlaylist(p.id)} />
        ))}
      </Shelf>
    </div>
  );
}

function LikedHero({ liked, loading }: { liked: MusicTrack[]; loading: boolean }) {
  const play = () => {
    if (liked.length) void playMusicBatch(liked, 0, "library");
  };
  return (
    <button
      type="button"
      onClick={play}
      onPointerDown={() => unlockAudio()}
      disabled={liked.length === 0}
      data-liked-hero=""
      className="group music-tile-hover relative flex min-h-32 flex-col justify-between overflow-hidden rounded-2xl bg-gradient-to-br from-accent via-accent-strong to-[#0d9488] p-4 text-left shadow-lg disabled:opacity-60 disabled:hover:scale-100 touch-manipulation"
    >
      {/* Floating decorative hearts */}
      <span className="pointer-events-none absolute -right-2 -top-4 text-white/10 heart-float" aria-hidden="true">
        <Heart size={80} filled />
      </span>
      <span className="pointer-events-none absolute right-8 top-2 text-white/[0.07] note-float" aria-hidden="true">
        <Heart size={40} filled />
      </span>
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/20 text-white shadow-sm backdrop-blur-sm">
        <Heart size={18} filled />
      </span>
      <span className="relative">
        <span className="block text-[15px] font-bold text-white">Liked Songs</span>
        <span className="mt-0.5 block text-[11px] text-white/80">
          {loading ? "Loading…" : liked.length === 0 ? "Tap a heart to fill this" : `${liked.length} song${liked.length === 1 ? "" : "s"} · tap to play`}
        </span>
      </span>
    </button>
  );
}

function RecentHero({
  recent,
  loading,
  onSearch,
}: {
  recent: MusicTrack[];
  loading: boolean;
  onSearch: () => void;
}) {
  const play = () => {
    if (recent.length) void playMusicBatch(recent, 0, "library");
  };
  return (
    <button
      type="button"
      onClick={recent.length ? play : onSearch}
      onPointerDown={() => unlockAudio()}
      className="music-tile-hover flex min-h-32 flex-col justify-between rounded-2xl border border-line/60 bg-panel/80 p-4 text-left backdrop-blur-sm touch-manipulation"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-accent/15 to-[#a855f7]/10 text-accent">
        <ClockGlyph />
      </span>
      <span>
        <span className="block text-[15px] font-bold text-ink">Recently played</span>
        <span className="mt-0.5 block text-[11px] text-mist">
          {loading ? "Loading…" : recent.length === 0 ? "Start listening" : `${recent.length} track${recent.length === 1 ? "" : "s"} · resume`}
        </span>
      </span>
    </button>
  );
}

/* ── shelf (horizontal cards) ─────────────────────────────────────────────── */

function Shelf({
  title,
  badge,
  loading,
  count,
  onPlayAll,
  action,
  empty,
  children,
}: {
  title: string;
  badge?: string;
  loading?: boolean;
  count: number;
  onPlayAll?: () => void;
  action?: { label: string; onClick: () => void };
  empty?: React.ReactNode;
  children: React.ReactNode;
}) {
  const kids = React.Children.toArray(children);
  return (
    <section className="mt-6" data-shelf={title}>
      <div className="music-shelf-accent flex items-center gap-2 pl-5 pr-4">
        <h3 className="text-[15px] font-bold text-ink">{title}</h3>
        {badge ? (
          <span className="rounded-full bg-gradient-to-r from-accent/20 to-[#a855f7]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent">
            {badge}
          </span>
        ) : null}
        <span className="flex-1" />
        {count > 1 && onPlayAll ? (
          <button
            type="button"
            onClick={() => {
              unlockAudio();
              onPlayAll();
            }}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent transition-all hover:bg-accent/10 hover:scale-105 active:scale-95"
          >
            Play all
          </button>
        ) : null}
        {action && !loading ? (
          <button
            type="button"
            onClick={action.onClick}
            className="rounded-full bg-inset px-3 py-1 text-[12px] font-semibold text-ink transition-all hover:bg-hover active:scale-95"
          >
            {action.label}
          </button>
        ) : null}
      </div>
      {loading ? (
        <div className="mt-2 flex gap-3 overflow-hidden px-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="w-36 shrink-0">
              <div className="aspect-square w-full animate-pulse rounded-xl bg-panel-2" />
              <div className="mt-2 h-3 w-4/5 animate-pulse rounded bg-panel-2" />
              <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded bg-panel-2" />
            </div>
          ))}
        </div>
      ) : count === 0 && empty ? (
        <div className="mx-4 mt-2">{empty}</div>
      ) : (
        <div className="mt-2 flex gap-3 overflow-x-auto px-4 pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {kids}
        </div>
      )}
    </section>
  );
}

/** Square artwork card for shelves — artwork, hover play, optional caption. */
function CardTile({
  track,
  queue,
  index = 0,
  source,
  caption,
}: {
  track: MusicTrack;
  queue: MusicTrack[];
  index?: number;
  source: "search" | "library";
  caption?: string;
}) {
  const player = usePlayerState();
  const isCurrent =
    player.current?.provider === track.provider && player.current?.trackId === track.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");

  const onPlay = async () => {
    if (playing) {
      pause();
      return;
    }
    if (isCurrent && player.status === "paused") {
      await resume();
      return;
    }
    await playMusicBatch(queue, index, source);
  };

  return (
    <div className="w-36 shrink-0 sm:w-40">
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
        className={`music-tile-hover group relative block aspect-square w-full overflow-hidden rounded-xl border bg-panel-2 touch-manipulation ${
          isCurrent ? "now-playing-ring border-accent/50" : "border-line/60 hover:border-line-strong"
        }`}
      >
        {track.artworkUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={track.artworkUrl}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-accent/10 to-[#a855f7]/10 text-accent/50">
            <MusicGlyph size={34} />
          </span>
        )}
        <span
          className={`absolute inset-0 flex items-end justify-between bg-gradient-to-t from-black/60 via-black/10 to-transparent p-2.5 transition-opacity ${
            isCurrent ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
          }`}
        >
          <span className={`flex h-10 w-10 items-center justify-center rounded-full text-white shadow-lg transition-all ${
            playing ? "bg-accent art-glow" : "bg-accent"
          }`}>
            {playing ? <PauseMini /> : <PlayMini />}
          </span>
          {caption ? null : playing ? <Waveform5 /> : null}
        </span>
      </button>
      <p className={`mt-1.5 truncate text-[13px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
        {track.title}
      </p>
      <p className="truncate text-[11px] text-mist">{caption || track.artist}</p>
    </div>
  );
}

/** Playlist card — cover mosaic (up to 1 artwork) + count. */
function PlaylistTile({ playlist, onOpen }: { playlist: PlaylistSummary; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="music-tile-hover w-36 shrink-0 text-left sm:w-40"
      data-playlist-tile=""
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-xl border border-line/60 bg-panel-2">
        {playlist.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={playlist.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-accent/10 to-[#a855f7]/10 text-accent/50">
            <ListGlyph />
          </span>
        )}
        {playlist.origin === "ai" ? (
          <span className="absolute left-2 top-2 rounded-full bg-gradient-to-r from-accent to-[#a855f7] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm">
            AI
          </span>
        ) : null}
        <span className="absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
          {playlist.songCount}
        </span>
      </span>
      <p className="mt-1.5 truncate text-[13px] font-semibold text-ink">{playlist.title}</p>
      <p className="truncate text-[11px] text-mist">
        {playlist.songCount} song{playlist.songCount === 1 ? "" : "s"}
        {playlist.createdByLabel ? ` · by ${playlist.createdByLabel}` : ""}
      </p>
    </button>
  );
}

/* ── Search (the local catalog) ───────────────────────────────────────────── */

/**
 * Shown only while the catalog has no genre tags to offer (empty or still
 * loading) — the real chips are derived from the catalog's genres below, so a
 * tap can only land on something the catalog actually has.
 */
const FALLBACK_CHIPS = ["pop", "rock", "acoustic", "workout", "chill"];

function SearchTab({ onShare }: { onShare: (t: MusicTrack) => void }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  const searching = debounced.length >= 2;
  const search = useCatalogSearch(debounced, searching);
  const browse = useCatalogBrowse(!searching);
  const items: CatalogSong[] = searching ? (search.data?.items ?? []) : (browse.data?.items ?? []);
  const loading = searching ? search.isLoading : browse.isLoading;

  // Suggestion chips are the catalog's own genres (deduped, capped), never a
  // hardcoded list that can dead-end into "No matches" for a library that
  // doesn't contain them.
  const chips = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of browse.data?.items ?? []) {
      const raw = (s.genre ?? "").trim();
      if (!raw) continue;
      for (const part of raw.split(/[\/,;|]+/)) {
        const g = part.trim();
        if (!g) continue;
        const k = g.toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          out.push(g);
        }
      }
      if (out.length >= 8) break;
    }
    return out;
  }, [browse.data]);
  const suggestionChips = chips.length > 0 ? chips : FALLBACK_CHIPS;

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: "6rem" }}
    >
      <div className="sticky top-0 z-10 border-b border-line/60 bg-canvas/80 px-4 py-3 backdrop-blur-xl">
        <div className="music-search-glow rounded-xl transition-shadow">
          <input
            ref={inputRef}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Songs, artists, albums, genres…"
            aria-label="Search the catalog"
            className="mc-input w-full border-line/50"
            autoFocus
          />
        </div>
        {!searching ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {suggestionChips.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setQ(s);
                  inputRef.current?.focus();
                }}
                className="rounded-full border border-line bg-panel px-3 py-1 text-[12px] font-medium text-ink transition-colors hover:bg-hover"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="px-4 py-3">
        {loading ? (
          <div className="space-y-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-2xl border border-line bg-panel p-2">
                <div className="h-12 w-12 shrink-0 animate-pulse rounded-lg bg-panel-2" />
                <div className="flex-1">
                  <div className="h-3.5 w-2/5 animate-pulse rounded bg-panel-2" />
                  <div className="mt-2 h-3 w-1/4 animate-pulse rounded bg-panel-2" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <Quiet>
            {searching
              ? "No matches in the catalog yet."
              : "The catalog is empty — an admin can add songs from Manage."}
          </Quiet>
        ) : (
          <>
            <p className="mb-2 px-1 text-[12px] text-fog">
              {searching ? "Results" : "Recently added"} · {items.length}
            </p>
            <SongList items={items} onShare={onShare} />
          </>
        )}
      </div>
    </div>
  );
}

/* ── Library ──────────────────────────────────────────────────────────────── */

function timeAgo(iso: string): string {
  const s = Math.max(0, Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type SortMode = "recent" | "az" | "artist";
const SORT_ORDER: SortMode[] = ["recent", "az", "artist"];
const SORT_LABEL: Record<SortMode, string> = {
  recent: "Recent",
  az: "A–Z",
  artist: "Artist",
};

function LibraryTab({
  isAdmin,
  onShare,
  onOpenPlaylist,
  onOpenAlbum,
  onNewPlaylist,
}: {
  isAdmin: boolean;
  onShare: (t: MusicTrack) => void;
  onOpenPlaylist: (id: string) => void;
  onOpenAlbum: (album: AlbumView) => void;
  onNewPlaylist: () => void;
}) {
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const browse = useCatalogBrowse(true);
  const playlists = usePlaylists(true);
  const liked = (saved.data?.items ?? []).map((r) => r.track);
  // Stable reference: the browse result array is a fresh [] on every render
  // while loading, which would otherwise invalidate the useMemos below (album
  // grouping, sorting) each render.
  const allSongs: CatalogSong[] = useMemo(() => browse.data?.items ?? [], [browse.data]);
  const pls = playlists.data?.items ?? [];

  // --- sort order for All songs (client-side, over the browsed rows) ---
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const sortedSongs = useMemo(() => {
    const arr = [...allSongs];
    if (sortMode === "az") {
      arr.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
    } else if (sortMode === "artist") {
      arr.sort(
        (a, b) =>
          a.artist.localeCompare(b.artist, undefined, { sensitivity: "base" }) ||
          a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
      );
    } else {
      arr.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return arr;
  }, [allSongs, sortMode]);

  // --- caps & view-all toggles ---
  const [showAllSongs, setShowAllSongs] = useState(false);
  const [showAllAlbums, setShowAllAlbums] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [showAllPlaylists, setShowAllPlaylists] = useState(false);
  const [showAllLiked, setShowAllLiked] = useState(false);

  // Albums derived from allSongs
  const albums = useMemo(() => {
    const map = new Map<string, { name: string; artist: string; songs: CatalogSong[]; coverUrl: string | null; latestAt: number }>();
    for (const s of allSongs) {
      const key = s.album.trim().toLowerCase();
      if (!key) continue;
      const existing = map.get(key);
      const ts = new Date(s.createdAt).getTime();
      if (!existing) {
        map.set(key, { name: s.album.trim(), artist: s.artist.trim(), songs: [s], coverUrl: s.artworkUrl ?? null, latestAt: ts });
      } else {
        existing.songs.push(s);
        if (ts > existing.latestAt) {
          existing.latestAt = ts;
          existing.coverUrl = s.artworkUrl ?? existing.coverUrl;
        }
      }
    }
    const list = Array.from(map.values()).map((a) => ({
      ...a,
      songs: a.songs.sort((x, y) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime()),
      count: a.songs.length,
    }));
    list.sort((a, b) => b.latestAt - a.latestAt);
    return list;
  }, [allSongs]);

  const SONGS_CAP = 20;
  const ALBUMS_CAP = 5;
  const RECENT_CAP = 10;
  const PLAYLISTS_CAP = 5;
  const LIKED_CAP = 20;

  const visibleSongs = showAllSongs ? sortedSongs : sortedSongs.slice(0, SONGS_CAP);
  const visibleAlbums = showAllAlbums ? albums : albums.slice(0, ALBUMS_CAP);
  const visiblePlaylists = showAllPlaylists ? pls : pls.slice(0, PLAYLISTS_CAP);
  const historyItems = history.data?.items ?? [];
  const visibleHistory = showAllRecent ? historyItems : historyItems.slice(0, RECENT_CAP);
  const visibleLiked = showAllLiked ? liked : liked.slice(0, LIKED_CAP);

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      style={{ paddingTop: 'var(--mc-mini-player-h, 0px)', paddingBottom: '6rem' } as React.CSSProperties}
    >
      {/* Playlists */}
      <div className="mb-2 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">Playlists {pls.length > 0 ? <span className="ml-1 text-[12px] font-medium text-fog">({pls.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {pls.length > PLAYLISTS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllPlaylists((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllPlaylists ? 'Show less' : `View all (${pls.length})`}
            </button>
          )}
          {isAdmin ? (
            <button
              type="button"
              onClick={onNewPlaylist}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              + New
            </button>
          ) : null}
        </div>
      </div>
      {playlists.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : pls.length === 0 ? (
        <EmptyHint icon={<ListGlyph />} text="No playlists yet." action={isAdmin ? { label: 'Create one', onClick: onNewPlaylist } : undefined} />
      ) : (
        <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
          {visiblePlaylists.map((p, i) => (
            <li key={p.id} className={i > 0 ? 'border-t border-line' : ''}>
              <button
                type="button"
                onClick={() => onOpenPlaylist(p.id)}
                className="flex w-full items-center gap-3 px-2.5 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-panel-2">
                  {p.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.coverUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-accent/60"><ListGlyph /></span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold text-ink">{p.title}</span>
                  <span className="block truncate text-[11px] text-mist">
                    {p.songCount} song{p.songCount === 1 ? '' : 's'}{p.origin === 'ai' ? ' · AI' : ''}
                    {p.createdByLabel ? ` · by ${p.createdByLabel}` : ''}
                  </span>
                </span>
                <ChevronGlyph />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Albums */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">Albums {albums.length > 0 ? <span className="ml-1 text-[12px] font-medium text-fog">({albums.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {albums.length > ALBUMS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllAlbums((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllAlbums ? 'Show less' : `View all (${albums.length})`}
            </button>
          )}
        </div>
      </div>
      {browse.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : albums.length === 0 ? (
        <EmptyHint icon={<MusicGlyph size={22} />} text="No albums yet — albums are grouped from song metadata." />
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {visibleAlbums.map((al) => (
            <button
              key={al.name.toLowerCase()}
              type="button"
              onClick={() =>
                onOpenAlbum({ name: al.name, artist: al.artist, coverUrl: al.coverUrl, songs: al.songs })
              }
              data-album-tile=""
              aria-label={`Open album ${al.name} by ${al.artist}`}
              className="music-tile-hover group flex flex-col overflow-hidden rounded-2xl border border-line bg-panel text-left"
            >
              <span className="relative block aspect-square w-full overflow-hidden bg-panel-2">
                {al.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={al.coverUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-accent/40"><MusicGlyph size={32} /></span>
                )}
                <span className="absolute bottom-1.5 right-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
                  {al.count} {al.count === 1 ? 'song' : 'songs'}
                </span>
              </span>
              <span className="p-2.5">
                <span className="block truncate text-[13px] font-semibold text-ink">{al.name}</span>
                <span className="block truncate text-[11px] text-mist">{al.artist}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {/* All songs - capped to 20 */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">All songs {allSongs.length > 0 ? <span className="ml-1 text-[12px] font-medium text-fog">({allSongs.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {allSongs.length > SONGS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllSongs((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllSongs ? 'Show less' : `View all (${allSongs.length})`}
            </button>
          )}
          {allSongs.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                const i = SORT_ORDER.indexOf(sortMode);
                setSortMode(SORT_ORDER[(i + 1) % SORT_ORDER.length]);
              }}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist hover:bg-accent/10 hover:text-ink"
              aria-label={`Sort songs: ${SORT_LABEL[sortMode]}`}
              title="Sort order — tap to cycle"
              data-sort-songs=""
            >
              Sort: {SORT_LABEL[sortMode]}
            </button>
          ) : null}
          {allSongs.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                void playMusicBatch(sortedSongs.map((s) => songToTrack(s)), 0, 'library');
              }}
              data-play-all=""
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              Play all
            </button>
          ) : null}
        </div>
      </div>
      {browse.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : allSongs.length === 0 ? (
        <EmptyHint
          icon={<MusicGlyph size={22} />}
          text={isAdmin ? 'The catalog is empty — add the first song from Manage.' : 'No songs yet — ask an admin to add some.'}
        />
      ) : (
        <>
          <SongList items={visibleSongs} onShare={onShare} />
          {!showAllSongs && allSongs.length > SONGS_CAP && (
            <p className="mt-2 px-1 text-[11px] text-fog">Showing {SONGS_CAP} latest of {allSongs.length} songs. Tap View all to see everything.</p>
          )}
        </>
      )}

      {/* Liked songs - capped */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">Liked Songs {liked.length > 0 ? <span className="ml-1 text-[12px] font-medium text-fog">({liked.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {liked.length > LIKED_CAP && (
            <button type="button" onClick={() => setShowAllLiked((v) => !v)} className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10">
              {showAllLiked ? 'Show less' : `View all (${liked.length})`}
            </button>
          )}
          {visibleLiked.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                void playMusicBatch(visibleLiked, 0, 'library');
              }}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              Play all
            </button>
          ) : null}
        </div>
      </div>
      {saved.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : liked.length === 0 ? (
        <EmptyHint icon={<Heart size={22} />} text="Songs you heart live here — on every device." />
      ) : (
        <>
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {visibleLiked.map((t, i) => (
              <li key={`${t.provider}:${t.trackId}`} className={i > 0 ? 'border-t border-line' : ''}>
                <TrackRow track={t} source="library" queue={visibleLiked} index={i} onShare={onShare} />
              </li>
            ))}
          </ul>
          {!showAllLiked && liked.length > LIKED_CAP && (
            <p className="mt-2 px-1 text-[11px] text-fog">Showing {LIKED_CAP} of {liked.length} liked songs.</p>
          )}
        </>
      )}

      {/* Recently played - capped to 10 */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">Recently played {historyItems.length > 0 ? <span className="ml-1 text-[12px] font-medium text-fog">({historyItems.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {historyItems.length > RECENT_CAP && (
            <button type="button" onClick={() => setShowAllRecent((v) => !v)} className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10">
              {showAllRecent ? 'Show less' : `View all (${historyItems.length})`}
            </button>
          )}
          {visibleHistory.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                const items = dedupe((visibleHistory ?? []).map((r) => r.track));
                if (items.length) void playMusicBatch(items, 0, 'library');
              }}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              Play all
            </button>
          ) : null}
        </div>
      </div>
      {history.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : historyItems.length === 0 ? (
        <EmptyHint icon={<ClockGlyph />} text="Play anything and it shows up here — your history, only yours." />
      ) : (
        <>
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {visibleHistory.map((r, i) => (
              <li key={r.id} className={i > 0 ? 'border-t border-line' : ''}>
                <TrackRow track={r.track} source="library" onShare={onShare} meta={timeAgo(r.playedAt)} />
              </li>
            ))}
          </ul>
          {!showAllRecent && historyItems.length > RECENT_CAP && (
            <p className="mt-2 px-1 text-[11px] text-fog">Showing {RECENT_CAP} latest of {historyItems.length}.</p>
          )}
        </>
      )}
    </div>
  );
}

/* ── song rows / lists ────────────────────────────────────────────────────── */

function dedupe(items: MusicTrack[]): MusicTrack[] {
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const t of items) {
    const k = `${t.provider}:${t.trackId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

function SongList({
  items,
  onShare,
}: {
  items: CatalogSong[];
  onShare?: (t: MusicTrack) => void;
}) {
  const tracks = useMemo(() => items.map(songToTrack), [items]);
  return (
    <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
      {items.map((s, i) => (
        <li key={s.id} className={i > 0 ? "border-t border-line" : ""}>
          <TrackRow
            track={tracks[i]!}
            source="search"
            onShare={onShare}
            queue={tracks}
            index={i}
            meta={s.genre ?? undefined}
            addedBy={s.addedBy}
          />
        </li>
      ))}
    </ul>
  );
}

function TrackRow({
  track,
  source,
  onShare,
  queue,
  index,
  meta,
  addedBy,
}: {
  track: MusicTrack;
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
  queue?: MusicTrack[];
  index?: number;
  meta?: string;
  /** The public credit for a catalog song ("Added by …"), when this row is one. */
  addedBy?: string | null;
}) {
  const player = usePlayerState();
  const isCurrent =
    player.current?.provider === track.provider && player.current?.trackId === track.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");
  const savedQ = useIsTrackSaved(track);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;

  const onPlay = async () => {
    if (playing) {
      pause();
      return;
    }
    if (isCurrent && player.status === "paused") {
      await resume();
      return;
    }
    if (queue && queue.length > 1 && typeof index === "number") {
      await playMusicBatch(queue, index, source);
      return;
    }
    await playMusicTrack(track, source);
  };

  const onAddQueue = () => {
    const added = addToQueue(track);
    toast(added ? "Added to queue" : "Already in queue");
  };

  return (
    <div className={`group flex items-center gap-3 px-2.5 py-2 transition-all hover:bg-hover/80 ${isCurrent ? "bg-accent/[0.04]" : ""}`}>
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        aria-label={playing ? "Pause" : `Play ${track.title}`}
        className="relative shrink-0 touch-manipulation"
      >
        <Artwork track={track} size={48} className={`${isCurrent ? "now-playing-ring rounded-md" : ""}`} />
        <span
          className={`absolute inset-0 flex items-center justify-center rounded-md bg-black/40 text-white transition-opacity ${
            playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          {playing ? <PauseMini /> : <PlayMini />}
        </span>
      </button>
      <button type="button" onClick={() => void onPlay()} className="min-w-0 flex-1 text-left">
        <span className={`block truncate text-[14px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
          {track.title}
        </span>
        <span className="block truncate text-[12px] text-mist">
          {track.artist}
          {meta ? ` · ${meta}` : track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
        </span>
        {addedBy ? (
          <span className="mt-0.5 block truncate text-[10px] text-fog" data-added-by="">
            Added by {addedBy}
          </span>
        ) : null}
      </button>
      {playing ? <Waveform5 /> : null}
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
      {onShare ? (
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
        aria-label={saved ? "Remove from liked songs" : "Save to liked songs"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          saved ? "text-accent" : "text-fog hover:bg-hover hover:text-ink"
        }`}
        data-like-toggle=""
      >
        <Heart size={18} filled={saved} />
      </button>
    </div>
  );
}

/* ── honest states & glyphs ───────────────────────────────────────────────── */

/**
 * A slim, honest banner shown across the Music surface while the browser
 * reports no connection — the one state a streaming library cannot fake its
 * way out of. It is informational, not a block: whatever is already buffered
 * keeps playing, and the banner leaves when the connection returns.
 */
export function OfflineHint({ offline }: { offline: boolean }) {
  if (!offline) return null;
  return (
    <div
      className="shrink-0 border-b border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-center text-[11px] font-medium text-amber-500"
      data-music-offline=""
      role="status"
    >
      You&apos;re offline — search and streaming need a connection.
    </div>
  );
}

function EmptyHint({
  icon,
  text,
  action,
}: {
  icon: React.ReactNode;
  text: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-line/60 bg-panel/30 px-6 py-7 text-center backdrop-blur-sm">
      <span className="text-accent/60">{icon}</span>
      <p className="mt-2 max-w-56 text-[13px] leading-snug text-mist">{text}</p>
      {action ? (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-3 rounded-full bg-gradient-to-r from-accent to-accent-strong px-4 py-1.5 text-[12px] font-semibold text-white shadow-md transition-all hover:shadow-lg hover:scale-105 active:scale-95"
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="px-1 py-6 text-center text-[13px] text-mist">{children}</p>;
}

/** 5-bar waveform indicator for "this is the playing track". */
function Waveform5() {
  return (
    <span className="waveform-5" aria-hidden="true">
      <span /><span /><span /><span /><span />
    </span>
  );
}

export function Heart({ size = 18, filled }: { size?: number; filled?: boolean }) {
  return filled ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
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
function ShieldGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 3.2l7 2.6v5.4c0 4.3-2.9 7.7-7 9.6-4.1-1.9-7-5.3-7-9.6V5.8l7-2.6z" strokeLinejoin="round" />
      <path d="M9 12.2l2.1 2.1L15.2 10" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function ChevronGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-fog" aria-hidden="true">
      <path d="M9 18l6-6-6-6" />
    </svg>
  );
}
function ClockGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
function CompassGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </svg>
  );
}
function SparkGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
    </svg>
  );
}
function ListGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h12M4 12h12M4 18h6" />
      <path d="M17 16a2.5 2.5 0 1 0 2 2.4V9l3-1" />
    </svg>
  );
}
function MusicGlyph({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}
