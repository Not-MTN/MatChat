"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { useOverlayBack } from "@/components/use-back-navigation";
import { BlendNodesIcon, DaypartIcon, VinylDiscIcon } from "@/components/ui/AppIcons";
import {
  playMusicBatch,
  playMusicTrack,
  useHistoryRecorder,
  useIsTrackSaved,
  useMusicAccess,
  useCatalogPages,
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
import { formatBytes, formatDuration } from "@/components/chat/uploads";
import { Artwork } from "./MiniPlayerBar";
import { ArrowBack } from "@/components/chat/icons";
import { ShareTrackToChat } from "./ShareTrackToChat";
import { AdminMusicSheet } from "./AdminMusicSheet";
import { StaffPanel } from "@/components/admin/StaffPanel";
import { NewPlaylistDialog, PlaylistSheet } from "./PlaylistSheet";
import { MusicBlendModal } from "./MusicBlendModal";
import {
  CrateDiggingModal,
  GroupMixtapesShelf,
  HeavyRotationShelf,
  MoodBpmFilterShelf,
} from "./MusicDiscoveryExtras";
import { AlbumSheet, type AlbumView } from "./AlbumSheet";
import { useCurrentUserId } from "@/lib/current-user";
import { useMusicSectionClaim } from "./music-section";
import { useOfflineTracks, removeTrackOffline, clearAllOfflineTracks, requestOfflinePersistence } from "@/lib/music/offline-cache";

/**
 * Music — a mode of the main pane, not a route.
 *
 * The catalog is OURS: platform admins upload songs with real metadata, curate
 * playlists, and the AI builds mixes from what exists. Three tabs:
 *   • Home    — hero, Liked Songs / Recently played cards, "Jump back in",
 *               "Made for you", playlists
 *   • Search  — the local catalog (title / artist / album / genre)
 *   • Library — all songs, playlists, liked songs, recently played
 *
 * Playback goes through the global player; leaving this surface never stops
 * the music.
 *
 * Visual language (design refresh): the surface wears its own always-dark
 * palette (.music-root, see globals.css) — near-black panels, teal accent,
 * photography-led hero and card shelves — independent of the app's day/night
 * theme, the way the game tables are scoped and fixed.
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
  const translateStaticLabel = usePersianText();
  const [tab, setTab] = useState<Tab>("home");
  const [shareTrack, setShareTrack] = useState<MusicTrack | null>(null);
  const [openPlaylistId, setOpenPlaylistId] = useState<string | null>(null);
  const [openAlbum, setOpenAlbum] = useState<AlbumView | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [newPlOpen, setNewPlOpen] = useState(false);
  const [blendOpen, setBlendOpen] = useState(false);
  const [crateOpen, setCrateOpen] = useState(false);
  const currentUserId = useCurrentUserId();
  const online = useOnline();

  useHistoryRecorder();

  // Tell the global player chrome we are the surface under it, so the mini
  // bar wears the Music section's dark skin here and the app theme in
  // chat/games. Above the early returns — hooks cannot be conditional — which
  // also means the playlist/album sheets (rendered in place of this tree)
  // keep the claim: they ARE the Music section.
  useMusicSectionClaim();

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
    <div className="music-root music-surface-bg flex h-full min-h-0 flex-1 flex-col" data-music-surface="">
      <header
        ref={topbarRef}
        className="relative shrink-0 border-b border-line/60 bg-panel px-3 pt-2.5 sm:px-4"
      >
        {/* One row: brand left, tabs true-centre, actions right. On phones the
            tabs drop to a row of their own. Grid (not an overlay) so nothing
            ever sits on top of another button. */}
        <div className="flex h-11 items-center gap-2 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
            <button
              type="button"
              onClick={onBack}
              aria-label={translateStaticLabel("Back")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink active:scale-95"
            >
              <ArrowBack />
            </button>
            <div className="flex min-w-0 items-center gap-2">
              <WaveformLogo />
              <span className="truncate text-[15px] font-extrabold tracking-tight text-ink">
                MatChat <span className="text-accent"><Trans text={"Music"} /></span>
              </span>
            </div>
          </div>
          <nav className="hidden items-center sm:flex" role="tablist" aria-label={translateStaticLabel("Music sections")}>
            <TabRow tab={tab} onChange={setTab} />
          </nav>
          <div className="ms-auto flex items-center gap-2 sm:ms-0 sm:justify-self-end">
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                setCrateOpen(true);
              }}
              data-crate-dig-button=""
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 text-[12px] font-bold text-amber-300 transition-colors hover:bg-amber-500/25 active:scale-95"
            >
              <VinylDiscIcon size={14} /> <Trans text={"Hooks"} />
            </button>
            <button
              type="button"
              onClick={() => setBlendOpen(true)}
              data-music-blend-button=""
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 text-[12px] font-bold text-emerald-300 transition-colors hover:bg-emerald-500/25 active:scale-95"
            >
              <BlendNodesIcon size={14} /> <Trans text={"Blend"} />
            </button>
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent("matchat:open-music-stats"));
              }}
              className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-line/60 bg-inset/50 px-3 text-[12px] font-bold text-mist transition-colors hover:text-ink active:scale-95"
            >
              <Trans text={"Insights"} />
            </button>
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent("matchat:open-audio-studio"));
              }}
              className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-line/60 bg-inset/50 px-3 text-[12px] font-bold text-mist transition-colors hover:text-ink active:scale-95"
            >
              <Trans text={"EQ"} />
            </button>
            {maySeeStaff ? (
              <button
                type="button"
                onClick={() => setStaffOpen(true)}
                data-music-staff-button=""
                className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-line/60 bg-inset/50 px-3 text-[12px] font-bold text-mist transition-colors hover:text-ink active:scale-95"
              >
                <ShieldGlyph />
                <Trans text={"Team"} />
              </button>
            ) : null}
            {isAdmin ? (
              <button
                type="button"
                onClick={() => setAdminOpen(true)}
                data-admin-music-button=""
                className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-accent px-3.5 text-[12px] font-bold text-white shadow-md transition-colors hover:scale-105 active:scale-95"
              >
                <PlusGlyph />
                <Trans text={"Manage"} />
              </button>
            ) : null}
          </div>
        </div>
        <nav className="flex justify-center pb-2 pt-1.5 sm:hidden" role="tablist" aria-label={translateStaticLabel("Music sections")}>
          <TabRow tab={tab} onChange={setTab} />
        </nav>
      </header>

      <OfflineHint offline={!online} />

      {tab === "home" ? (
        <HomeTab
          isAdmin={isAdmin}
          onSearch={() => setTab("search")}
          onOpenPlaylist={(id) => setOpenPlaylistId(id)}
          onNewPlaylist={() => setNewPlOpen(true)}
          onShare={setShareTrack}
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
      <MusicBlendModal
        open={blendOpen}
        onClose={() => setBlendOpen(false)}
        onOpenPlaylist={(id) => setOpenPlaylistId(id)}
      />
      <CrateDiggingModal
        open={crateOpen}
        onClose={() => setCrateOpen(false)}
        onShare={(tr) => {
          setCrateOpen(false);
          setShareTrack(tr);
        }}
      />
    </div>
  );
}

/* ── tabs ─────────────────────────────────────────────────────────────────── */

function TabRow({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const tabs: [Tab, string][] = [
    ["home", "Home"],
    ["search", "Search"],
    ["library", "Library"]
  ];
  return (
    <div className="flex items-center gap-1">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => onChange(id)}
          className={`relative flex h-11 min-w-14 items-center justify-center rounded-lg px-3 text-[13px] font-semibold transition-colors touch-manipulation ${
            tab === id ? "text-ink" : "text-mist hover:text-ink"
          }`}
          data-music-tab={id}
        >
          {label}
          <span
            aria-hidden="true"
            className={`absolute inset-x-2.5 bottom-0 h-[2.5px] rounded-full bg-accent transition-opacity ${
              tab === id ? "opacity-100" : "opacity-0"
            }`}
          />
        </button>
      ))}
    </div>
  );
}

function WaveformLogo() {
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center gap-[2.5px]" aria-hidden="true">
      {[4, 8, 12, 7, 10].map((h, i) => (
        <span
          key={i}
          className="w-[2.5px] rounded-full bg-accent"
          style={{ height: `${h}px`, opacity: 1 - i * 0.08 }}
        />
      ))}
    </span>
  );
}

/* ── Home ─────────────────────────────────────────────────────────────────── */

function greeting(): { text: string; hour: number } {
  const h = new Date().getHours();
  if (h < 5) return { text: "Night owl session", hour: h };
  if (h < 12) return { text: "Good morning", hour: h };
  if (h < 18) return { text: "Good afternoon", hour: h };
  return { text: "Good evening", hour: h };
}

/**
 * The hero's featured pick: the top of the personal mix when the recommender
 * has one (it plays immediately), otherwise the most recent track (resume).
 * Photography-led like the design, but every word of it is real data — no
 * placeholder playlist ever appears.
 */
function useFeatured(
  recItems: { track: MusicTrack; reason: string }[],
  recent: MusicTrack[]
): { title: string; sub: string; track: MusicTrack; queue: MusicTrack[]; source: "search" | "library" } | null {
  return useMemo(() => {
    if (recItems.length > 0) {
      const first = recItems[0]!;
      return {
        title: first.track.title,
        sub: first.reason || `By ${first.track.artist}`,
        track: first.track,
        queue: recItems.map((r) => r.track),
        source: "search" as const,
      };
    }
    if (recent.length > 0) {
      const t = recent[0]!;
      return {
        title: t.title,
        sub: `Resume · ${t.artist}`,
        track: t,
        queue: recent,
        source: "library" as const,
      };
    }
    return null;
  }, [recItems, recent]);
}

function HomeTab({
  isAdmin,
  onSearch,
  onOpenPlaylist,
  onNewPlaylist,
  onShare,
}: {
  isAdmin: boolean;
  onSearch: () => void;
  onOpenPlaylist: (id: string) => void;
  onNewPlaylist: () => void;
  onShare: (track: MusicTrack) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const recommend = useRecommendations();
  const playlists = usePlaylists();
  const player = usePlayerState();

  const liked = (saved.data?.items ?? []).map((r) => r.track);
  const recent = dedupe((history.data?.items ?? []).map((r) => r.track));
  const pls = playlists.data?.items ?? [];
  const mixMode = recommend.data?.mode;
  const recItems = recommend.data?.items ?? [];

  const featured = useFeatured(recItems, recent);
  const featuredLive =
    !!featured &&
    player.current?.provider === featured.track.provider &&
    player.current?.trackId === featured.track.trackId &&
    (player.status === "playing" || player.status === "loading");
  const featuredPaused =
    !!featured &&
    player.current?.provider === featured.track.provider &&
    player.current?.trackId === featured.track.trackId &&
    player.status === "paused";

  const onFeaturedPlay = () => {
    if (!featured) return;
    if (featuredLive) {
      pause();
      return;
    }
    if (featuredPaused) {
      void resume();
      return;
    }
    void playMusicBatch(featured.queue, 0, featured.source);
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: "6rem" }}
    >
      {/* Hero — greeting over the artwork, featured pick with its own play */}
      <section className="px-4 pt-4" data-music-hero="">
        <div className="relative overflow-hidden rounded-2xl border border-line/50 bg-panel">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/music-hero.jpg"
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover" loading="lazy" decoding="async" />
          <span className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/45 to-black/15" aria-hidden="true" />
          <div className="relative flex min-h-[200px] flex-col justify-between gap-4 p-4 sm:flex-row sm:items-end sm:p-5">
            <div className="min-w-0 flex-1">
              <h2 className="inline-flex items-center gap-2.5 text-[24px] font-extrabold leading-tight text-white sm:text-[30px]">
                <span>{greeting().text}</span>
                <DaypartIcon hour={greeting().hour} size={24} className="text-amber-300" />
              </h2>
              <p className="mt-0.5 text-[13px] text-white/70"><Trans text={"Your music, your way."} /></p>
              {featured ? (
                <button
                  type="button"
                  onClick={onFeaturedPlay}
                  onPointerDown={() => unlockAudio()}
                  className="group mt-4 flex items-center gap-3 text-start"
                >
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white shadow-lg transition-colors group-hover:scale-105 active:scale-95 ${
                      featuredLive ? "bg-accent" : "bg-accent/90 group-hover:bg-accent"
                    }`}
                  >
                    {featuredLive ? <PauseMini /> : <PlayMini />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-bold text-white">{featured.title}</span>
                    <span className="block truncate text-[12px] text-white/70">{featured.sub}</span>
                  </span>
                </button>
              ) : null}
            </div>
            {featured ? (
              <button
                type="button"
                onClick={onFeaturedPlay}
                onPointerDown={() => unlockAudio()}
                aria-label={featuredLive ? localizedUi("Pause featured") : localizedUi("Play featured")}
                title={featuredLive ? "Pause" : "Play"}
                className="hidden h-14 w-14 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/40 text-white shadow-xl transition-colors hover:scale-105 hover:border-accent hover:bg-accent active:scale-95 sm:flex"
              >
                {featuredLive ? <PauseGlyph20 /> : <PlayGlyph20 />}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Quick cards — Liked Songs + Recently played */}
      <div className="mt-3 grid grid-cols-1 gap-3 px-4 sm:grid-cols-2">
        <LikedCard liked={liked} loading={saved.isLoading} />
        <RecentCard recent={recent} loading={history.isLoading} onSearch={onSearch} />
      </div>

      {/* #15 Contacts' Heavy Rotation + #12 Auto-Collected Group Mixtapes + #10 BPM/Key/Mood Filter */}
      <HeavyRotationShelf />
      <GroupMixtapesShelf />
      <MoodBpmFilterShelf onShare={onShare} />

      <Shelf
        title={translateStaticLabel("Jump back in")}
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
        title={translateStaticLabel("Made for you")}
        badge={mixMode === "ai" ? "AI" : mixMode === "smart" ? "Smart" : undefined}
        loading={recommend.isLoading}
        count={recItems.length}
        onPlayAll={() => {
          if (recItems.length) void playMusicBatch(recItems.map((r) => r.track), 0, "search");
        }}
        empty={
          <EmptyHint icon={<SparkGlyph />} text="Play or like a few songs and your mix appears here." />
        }
      >
        {recItems.map((r, i) => (
          <MixCard
            key={`${r.track.provider}:${r.track.trackId}`}
            track={r.track}
            caption={r.reason}
            index={i}
            queue={recItems.map((x) => x.track)}
            source="search"
          />
        ))}
      </Shelf>

      <Shelf
        title={translateStaticLabel("Playlists")}
        loading={playlists.isLoading}
        count={pls.length}
        action={isAdmin ? { label: "New", onClick: onNewPlaylist } : undefined}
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

function LikedCard({ liked, loading }: { liked: MusicTrack[]; loading: boolean }) {
  const play = () => {
    if (liked.length) void playMusicBatch(liked, 0, "library");
  };
  const covers = liked
    .slice(0, 8)
    .map((t) => t.artworkUrl)
    .filter((u): u is string => !!u);
  return (
    <button
      type="button"
      onClick={play}
      onPointerDown={() => unlockAudio()}
      disabled={liked.length === 0}
      data-liked-hero=""
      className="group relative flex flex-col gap-3 overflow-hidden rounded-2xl border border-line/50 bg-panel p-4 text-start transition-colors hover:border-line-strong hover:bg-panel-2 active:scale-[0.99] disabled:opacity-60 disabled:hover:scale-100 touch-manipulation"
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-md">
          <Heart size={15} filled />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold text-ink"><Trans text={"Liked Songs"} /></span>
          <span className="block truncate text-[12px] text-mist">
            {loading ? "Loading…" : `${liked.length} song${liked.length === 1 ? "" : "s"}`}
          </span>
        </span>
        {liked.length > 0 ? (
          <span className="grid shrink-0 grid-cols-4 gap-1" aria-hidden="true">
            {covers.map((u, i) => (
              <span key={`${u}-${i}`} className="h-8 w-8 overflow-hidden rounded-md bg-panel-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <span className="flex items-center justify-end">
        {liked.length === 0 ? (
          <span className="text-[11px] text-fog"><Trans text={"Tap a heart to fill this"} /></span>
        ) : (
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-white shadow-lg transition-colors group-hover:scale-105 group-active:scale-95">
            <PlayMini />
          </span>
        )}
      </span>
    </button>
  );
}

function RecentCard({
  recent,
  loading,
  onSearch,
}: {
  recent: MusicTrack[];
  loading: boolean;
  onSearch: () => void;
}) {
  const localizedUi = useUiText();
  const play = () => {
    if (recent.length) void playMusicBatch(recent, 0, "library");
  };
  const covers = recent
    .slice(0, 3)
    .map((t) => t.artworkUrl)
    .filter((u): u is string => !!u);
  return (
    <button
      type="button"
      onClick={recent.length ? play : onSearch}
      onPointerDown={() => unlockAudio()}
      className="group relative flex flex-col gap-3 overflow-hidden rounded-2xl border border-line/50 bg-panel p-4 text-start transition-colors hover:border-line-strong hover:bg-panel-2 active:scale-[0.99] touch-manipulation"
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line/60 bg-inset text-mist">
          <ClockGlyph />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold text-ink"><Trans text={"Recently played"} /></span>
          <span className="block truncate text-[12px] text-mist">
            {loading ? "Loading…" : recent.length === 0 ? localizedUi("Start listening") : localizedUi("Continue listening")}
          </span>
        </span>
        {covers.length > 0 ? (
          <span className="flex shrink-0 items-center" aria-hidden="true">
            {covers.map((u, i) => (
              <span
                key={`${u}-${i}`}
                className="relative h-14 w-14 overflow-hidden rounded-lg border border-white/10 shadow-lg"
                style={{ transform: `rotate(${(i - 1) * 9}deg)`, marginInlineStart: i === 0 ? 0 : "-18px", zIndex: i + 1 }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <span className="flex items-center justify-end">
        <span className="rounded-full bg-accent px-4 py-1.5 text-[12px] font-bold text-white shadow-md transition-colors group-hover:scale-105 group-active:scale-95">
          {recent.length ? "Resume" : localizedUi("Start listening")}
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollMore = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dir = window.getComputedStyle(el).direction === "rtl" ? -1 : 1;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
  };
  return (
    <section className="mt-6" data-shelf={title}>
      <div className="flex items-center gap-2 ps-5 pe-4">
        <h3 className="text-[16px] font-bold text-ink">{title}</h3>
        {badge ? (
          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent">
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
            data-play-all=""
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent transition-colors hover:bg-accent/10 active:scale-95"
          >
            <Trans text={"Play all"} />
          </button>
        ) : null}
        {action && !loading ? (
          <button
            type="button"
            onClick={action.onClick}
            className="rounded-full bg-inset px-3 py-1 text-[12px] font-semibold text-ink transition-colors hover:bg-hover active:scale-95"
          >
            {action.label}
          </button>
        ) : null}
        {kids.length > 0 ? (
          <button
            type="button"
            onClick={scrollMore}
            aria-label={`See more ${title}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-ink"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="rtl-mirror"
              aria-hidden="true"
            >
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        ) : null}
      </div>
      {loading ? (
        <div className="mt-2 flex gap-3 overflow-hidden px-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="w-32 shrink-0 sm:w-36">
              <div className="aspect-square w-full animate-pulse rounded-xl bg-white/[0.06]" />
              <div className="mt-2 h-3 w-4/5 animate-pulse rounded bg-white/[0.06]" />
              <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded bg-white/[0.06]" />
            </div>
          ))}
        </div>
      ) : count === 0 && empty ? (
        <div className="mx-4 mt-2">{empty}</div>
      ) : (
        <div
          ref={scrollRef}
          className="mt-2 flex gap-3 overflow-x-auto px-4 pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {kids}
        </div>
      )}
    </section>
  );
}

/** Square artwork card — cover with a bottom overlay: play + title + artist. */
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
    <div className="w-32 shrink-0 sm:w-36">
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
        className={`music-tile-hover group relative block aspect-square w-full overflow-hidden rounded-xl border bg-panel-2 touch-manipulation ${
          isCurrent ? "now-playing-ring border-accent/60" : "border-line/40 hover:border-line-strong"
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
          <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-accent/25 to-[#a855f7]/20 text-accent/70">
            <MusicGlyph size={34} />
          </span>
        )}
        <span
          className="absolute inset-0 flex items-end bg-gradient-to-t from-black/80 via-black/25 to-transparent p-2.5"
          aria-hidden="true"
        >
          <span className="flex w-full items-center gap-2">
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full shadow-lg transition-colors ${
                playing
                  ? "bg-accent text-white"
                  : "bg-white/90 text-neutral-900 group-hover:bg-accent group-hover:text-white"
              }`}
            >
              {playing ? <PauseMini /> : <PlayMini />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-white">
                {track.title}
                {playing ? " ·" : ""}
              </span>
              <span className="block truncate text-[11px] text-white/65">{caption || track.artist}</span>
            </span>
            {playing ? <Waveform5 /> : null}
          </span>
        </span>
      </button>
    </div>
  );
}

/** Wide mix card — artwork (or a deterministic gradient) under a text overlay. */
const MIX_GRADIENTS = [
  "linear-gradient(135deg, #312e81 0%, #6d28d9 55%, #db2777 100%)",
  "linear-gradient(135deg, #7c2d12 0%, #c2410c 50%, #f59e0b 100%)",
  "linear-gradient(135deg, #0f172a 0%, #334155 60%, #64748b 100%)",
  "linear-gradient(135deg, #164e63 0%, #0e7490 55%, #22d3ee 100%)"
];

function MixCard({
  track,
  caption,
  index = 0,
  queue,
  source,
}: {
  track: MusicTrack;
  caption?: string;
  index?: number;
  queue: MusicTrack[];
  source: "search" | "library";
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
    <button
      type="button"
      onClick={() => void onPlay()}
      onPointerDown={() => unlockAudio()}
      aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
      className="group relative aspect-[16/10] w-40 shrink-0 overflow-hidden rounded-xl border border-line/40 text-start transition-colors hover:border-line-strong active:scale-[0.99] touch-manipulation sm:w-48"
      style={track.artworkUrl ? undefined : { background: MIX_GRADIENTS[index % MIX_GRADIENTS.length] }}
    >
      {track.artworkUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={track.artworkUrl}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
        />
      ) : null}
      <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/10" aria-hidden="true" />
      <span className="absolute inset-x-0 bottom-0 p-3">
        <span className="block truncate text-[14px] font-bold text-white">{track.title}</span>
        <span className="block truncate text-[11px] text-white/65">{caption || track.artist}</span>
      </span>
      <span
        className={`absolute end-2.5 bottom-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white shadow-lg transition-colors ${
          playing ? "opacity-100" : "translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100"
        }`}
        aria-hidden="true"
      >
        {playing ? <PauseMini /> : <PlayMini />}
      </span>
    </button>
  );
}

/** Playlist card — cover mosaic (up to 1 artwork) + count. */
function PlaylistTile({ playlist, onOpen }: { playlist: PlaylistSummary; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="music-tile-hover w-32 shrink-0 text-start sm:w-36"
      data-playlist-tile=""
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-xl border border-line/40 bg-panel-2">
        {playlist.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={playlist.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-accent/20 to-[#a855f7]/15 text-accent/60">
            <ListGlyph />
          </span>
        )}
        {playlist.origin === "ai" ? (
          <span className="absolute start-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm">
            AI
          </span>
        ) : null}
        <span className="absolute bottom-2 end-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white">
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

function SearchTab({ onShare }: { onShare: (t: MusicTrack) => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sort, setSort] = useState<"recent" | "title" | "artist" | "album">("recent");
  const [genre, setGenre] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  const [debouncedGenre, setDebouncedGenre] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedGenre(genre.trim()), 250);
    return () => window.clearTimeout(id);
  }, [genre]);
  const searching = debounced.length > 0;
  const catalog = useCatalogPages(debounced, debouncedGenre, sort);
  const items = catalog.data?.pages.flatMap((page) => page.items) ?? [];
  const loading = catalog.isLoading;
  const failed = catalog.isError && !catalog.data;

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingTop: "var(--mc-mini-player-h, 0px)", paddingBottom: "6rem" }}
    >
      <div className="sticky top-0 z-10 border-b border-line/60 bg-canvas px-4 py-3">
        <div className="rounded-xl">
          <input
            ref={inputRef}
            type="search"
            value={q}
            maxLength={100}
            onChange={(e) => { setQ(e.target.value); setGenre(""); }}
            placeholder={translateStaticLabel("Songs, artists, albums, genres…")}
            aria-label={translateStaticLabel("Search the catalog")}
            className="mc-input w-full border-line/50"
            autoFocus
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <label className="flex items-center gap-1 text-xs text-mist">{localizedUi("Sort")}
            <select aria-label={localizedUi("Sort songs")} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="rounded-lg border border-line bg-panel px-2 py-1 text-ink">
              <option value="recent">{localizedUi("Newest first")}</option><option value="title">{localizedUi("Title")}</option><option value="artist">{localizedUi("Artist")}</option><option value="album">{localizedUi("Album")}</option>
            </select>
          </label>
          <label className="flex items-center gap-1 text-xs text-mist">{localizedUi("Genre")}
            <input aria-label={localizedUi("Filter by genre")} value={genre} maxLength={60} onChange={(e) => setGenre(e.target.value)} placeholder={localizedUi("Any genre")} className="w-32 rounded-lg border border-line bg-panel px-2 py-1 text-ink" />
          </label>
        </div>
        <p className="mt-1 text-[11px] text-fog">{localizedUi("Genre matches a complete tag across the catalog.")}</p>
      </div>

      <div className="px-4 py-3">
        {failed ? (
          <div role="alert" className="rounded-xl border border-line p-4 text-sm text-mist">{localizedUi("Could not load songs.")} <button type="button" className="font-semibold text-accent" onClick={() => void catalog.refetch()}>{localizedUi("Retry")}</button></div>
        ) : loading ? (
          <div className="space-y-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-2xl border border-line bg-panel p-2">
                <div className="h-12 w-12 shrink-0 animate-pulse rounded-lg bg-white/[0.06]" />
                <div className="flex-1">
                  <div className="h-3.5 w-2/5 animate-pulse rounded bg-white/[0.06]" />
                  <div className="mt-2 h-3 w-1/4 animate-pulse rounded bg-white/[0.06]" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <Quiet>
            {genre ? localizedUi("No songs match this genre.") : searching
              ? localizedUi("No matches in the catalog yet.")
              : localizedUi("The catalog is empty — an admin can add songs from Manage.")}
          </Quiet>
        ) : (
          <>
            <p className="mb-2 px-1 text-[12px] text-fog">
              {localizedUi("Loaded results")} · {items.length}
            </p>
            <SongList items={items} onShare={onShare} />
            {catalog.hasNextPage ? <button type="button" disabled={catalog.isFetchingNextPage} onClick={() => void catalog.fetchNextPage()} className="mt-3 rounded-lg border border-line bg-panel px-4 py-2 text-sm text-ink disabled:opacity-50">{catalog.isFetchingNextPage ? localizedUi("Loading…") : localizedUi("Load more")}</button> : null}
            {catalog.isFetchNextPageError ? <p role="alert" className="mt-2 text-sm text-mist">{localizedUi("Could not load more songs. Try again.")}</p> : null}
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
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const browse = useCatalogPages("", "", sortMode === "az" ? "title" : sortMode);
  const playlists = usePlaylists(true);
  const liked = (saved.data?.items ?? []).map((r) => r.track);
  // Each page is already ordered by the server over the entire catalog.
  const allSongs = useMemo(() => browse.data?.pages.flatMap((page) => page.items) ?? [], [browse.data]);
  const sortedSongs = allSongs;
  const pls = playlists.data?.items ?? [];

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
      const key = `${s.album.trim().toLowerCase()}\0${s.artist.trim().toLowerCase()}`;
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
  const myPls = playlists.data?.myPlaylists ?? [];
  const offlineEntries = useOfflineTracks();
  const visiblePlaylists = showAllPlaylists ? pls : pls.slice(0, PLAYLISTS_CAP);
  const historyItems = history.data?.items ?? [];
  const visibleHistory = showAllRecent ? historyItems : historyItems.slice(0, RECENT_CAP);
  const visibleLiked = showAllLiked ? liked : liked.slice(0, LIKED_CAP);

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      style={{ paddingTop: 'var(--mc-mini-player-h, 0px)', paddingBottom: '6rem' } as React.CSSProperties}
    >
      {/* Personal & Collaborative Playlists */}
      <div className="mb-2 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">
          <Trans text={"Your & Group Playlists"} />
          {myPls.length > 0 ? (
            <span className="ms-1 text-[12px] font-medium text-fog">({myPls.length})</span>
          ) : null}
        </h3>
        <button
          type="button"
          onClick={() => {
            window.dispatchEvent(new CustomEvent("matchat:new-playlist"));
          }}
          className="rounded-full bg-accent/15 px-3 py-1 text-[12px] font-bold text-accent hover:bg-accent/25"
        >
          + <Trans text={"New Playlist"} />
        </button>
      </div>
      {myPls.length === 0 ? (
        <p className="mb-6 rounded-2xl border border-dashed border-line px-4 py-4 text-center text-[12px] text-mist">
          <Trans text={"Create personal mixes or collaborative group playlists anyone in your group can add to."} />
        </p>
      ) : (
        <ul className="mb-6 overflow-hidden rounded-2xl border border-line bg-panel">
          {myPls.map((p, i) => (
            <li key={p.id} className={i > 0 ? "border-t border-line" : ""}>
              <button
                type="button"
                onClick={() => onOpenPlaylist(p.id)}
                className="flex w-full items-center gap-3 px-2.5 py-2 text-start transition-colors hover:bg-hover"
              >
                <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-panel-2">
                  {p.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-accent/60"><ListGlyph /></span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold text-ink">{p.title}</span>
                  <span className="block truncate text-[11px] text-mist">
                    {p.songCount} song{p.songCount === 1 ? "" : "s"} ·{" "}
                    {p.visibility === "collaborative"
                      ? "Collaborative"
                      : p.visibility === "private"
                        ? "Private"
                        : "Public"}
                  </span>
                </span>
                <ChevronGlyph />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Offline Cached Downloads */}
      {offlineEntries.length > 0 ? (
        <div className="mb-6">
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="text-[15px] font-bold text-ink">
              <Trans text={"Offline Downloads"} />
              <span className="ms-1 text-[12px] font-medium text-fog">
                ({offlineEntries.length}) · {formatBytes(offlineEntries.reduce((sum, entry) => sum + (Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : 0), 0))}
              </span>
            </h3>
            <button type="button" className="min-h-9 rounded-lg px-2 text-xs font-semibold text-mist hover:text-danger"
              onClick={() => { if (window.confirm(localizedUi("Remove all offline downloads from this device?"))) void clearAllOfflineTracks(); }}>
              {localizedUi("Remove all")}
            </button>
          </div>
          <p className="mb-2 px-1 text-[11px] text-fog">{localizedUi("The browser can remove downloads when storage is needed.")} <button type="button" className="text-accent underline" onClick={() => void requestOfflinePersistence().then((granted) => toast(granted === true ? localizedUi("Persistent storage granted, where supported.") : granted === false ? localizedUi("Persistent storage was not granted. Downloads may be removed.") : localizedUi("Persistent storage is unavailable in this browser.")))}>{localizedUi("Request persistent storage")}</button></p>
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {offlineEntries.map((entry, idx) => (
              <li
                key={entry.key}
                className={`flex items-center gap-3 px-2.5 py-2 ${idx > 0 ? "border-t border-line" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => void playMusicTrack(entry.track, "library")}
                  onPointerDown={() => unlockAudio()}
                  className="flex min-w-0 flex-1 items-center gap-3 text-start hover:opacity-90"
                >
                  {entry.track.artworkUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={entry.track.artworkUrl}
                      alt=""
                      className="h-10 w-10 shrink-0 rounded-lg object-cover" loading="lazy" decoding="async" />
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">
                      {entry.track.title}
                    </span>
                    <span className="block truncate text-[11px] text-mist">
                      {entry.track.artist} · {(entry.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void removeTrackOffline(entry.track)}
                  aria-label={`Remove ${entry.track.title} from offline downloads`}
                  className="rounded-full px-2.5 py-1 text-[11px] font-semibold text-fog hover:text-danger"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Playlists */}
      <div className="mb-2 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink"><Trans text={"Playlists"} /> {pls.length > 0 ? <span className="ms-1 text-[12px] font-medium text-fog">({pls.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {pls.length > PLAYLISTS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllPlaylists((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllPlaylists ? localizedUi("Show less") : `View all (${pls.length})`}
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
        <Quiet><Trans text={"Loading…"} /></Quiet>
      ) : pls.length === 0 ? (
        <EmptyHint icon={<ListGlyph />} text="No playlists yet." action={isAdmin ? { label: 'Create one', onClick: onNewPlaylist } : undefined} />
      ) : (
        <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
          {visiblePlaylists.map((p, i) => (
            <li key={p.id} className={i > 0 ? 'border-t border-line' : ''}>
              <button
                type="button"
                onClick={() => onOpenPlaylist(p.id)}
                className="flex w-full items-center gap-3 px-2.5 py-2 text-start transition-colors hover:bg-hover"
              >
                <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-panel-2">
                  {p.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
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
        <h3 className="text-[15px] font-bold text-ink"><Trans text={"Albums"} /> {albums.length > 0 ? <span className="ms-1 text-[12px] font-medium text-fog">({albums.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {albums.length > ALBUMS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllAlbums((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllAlbums ? localizedUi("Show less") : `View all (${albums.length})`}
            </button>
          )}
        </div>
      </div>
      {browse.isLoading ? (
        <Quiet><Trans text={"Loading…"} /></Quiet>
      ) : albums.length === 0 ? (
        <EmptyHint icon={<MusicGlyph size={22} />} text="No albums yet — albums are grouped from song metadata." />
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {visibleAlbums.map((al) => (
            <button
              key={`${al.name.toLowerCase()}\0${al.artist.toLowerCase()}`}
              type="button"
              onClick={() =>
                onOpenAlbum({ name: al.name, artist: al.artist, coverUrl: al.coverUrl, songs: al.songs })
              }
              data-album-tile=""
              aria-label={`Open album ${al.name} by ${al.artist}`}
              className="music-tile-hover group flex flex-col overflow-hidden rounded-2xl border border-line bg-panel text-start"
            >
              <span className="relative block aspect-square w-full overflow-hidden bg-panel-2">
                {al.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={al.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-accent/40"><MusicGlyph size={32} /></span>
                )}
                <span className="absolute bottom-1.5 end-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white">
                  {al.count} {al.count === 1 ? localizedUi("song") : localizedUi("songs")}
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

      {browse.hasNextPage ? <p className="mt-2 text-[11px] text-fog">{localizedUi("Albums and play queues include loaded songs only.")}</p> : null}

      {/* All songs, progressively loaded */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink"><Trans text={"All songs"} /> {allSongs.length > 0 ? <span className="ms-1 text-[12px] font-medium text-fog">({allSongs.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {allSongs.length > SONGS_CAP && (
            <button
              type="button"
              onClick={() => setShowAllSongs((v) => !v)}
              className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              {showAllSongs ? localizedUi("Show less") : `View all (${allSongs.length})`}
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
              title={translateStaticLabel("Sort order — tap to cycle")}
              data-sort-songs=""
            >
              <PersianText text={"Sort:"} /> {SORT_LABEL[sortMode]}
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
              {browse.hasNextPage ? localizedUi("Play loaded") : localizedUi("Play all")}
            </button>
          ) : null}
        </div>
      </div>
      {browse.isLoading ? (
        <Quiet><Trans text={"Loading…"} /></Quiet>
      ) : browse.isError && !browse.data ? (
        <p role="alert" className="text-sm text-mist">{localizedUi("Could not load songs.")} <button type="button" className="text-accent" onClick={() => void browse.refetch()}>{localizedUi("Retry")}</button></p>
      ) : allSongs.length === 0 ? (
        <EmptyHint
          icon={<MusicGlyph size={22} />}
          text={isAdmin ? 'The catalog is empty — add the first song from Manage.' : 'No songs yet — ask an admin to add some.'}
        />
      ) : (
        <>
          <SongList items={visibleSongs} onShare={onShare} />
          {!showAllSongs && allSongs.length > SONGS_CAP && (
            <p className="mt-2 px-1 text-[11px] text-fog"><PersianText text={"Showing"} /> {SONGS_CAP} of {allSongs.length} loaded songs. Tap View all to see them.</p>
          )}
          {browse.hasNextPage ? <button type="button" disabled={browse.isFetchingNextPage} onClick={() => { setShowAllSongs(true); void browse.fetchNextPage(); }} className="mt-3 rounded-lg border border-line bg-panel px-4 py-2 text-sm text-ink disabled:opacity-50">{browse.isFetchingNextPage ? localizedUi("Loading…") : localizedUi("Load more songs")}</button> : null}
          {browse.isFetchNextPageError ? <p role="alert" className="mt-2 text-sm text-mist">{localizedUi("Could not load more songs. Try again.")}</p> : null}
        </>
      )}

      {/* Liked songs - capped */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink"><Trans text={"Liked Songs"} /> {liked.length > 0 ? <span className="ms-1 text-[12px] font-medium text-fog">({liked.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {liked.length > LIKED_CAP && (
            <button type="button" onClick={() => setShowAllLiked((v) => !v)} className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10">
              {showAllLiked ? localizedUi("Show less") : `View all (${liked.length})`}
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
              <Trans text={"Play all"} />
            </button>
          ) : null}
        </div>
      </div>
      {saved.isLoading ? (
        <Quiet><Trans text={"Loading…"} /></Quiet>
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
            <p className="mt-2 px-1 text-[11px] text-fog"><PersianText text={"Showing"} /> {LIKED_CAP} of {liked.length} liked songs.</p>
          )}
        </>
      )}

      {/* Recently played - capped to 10 */}
      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink"><Trans text={"Recently played"} /> {historyItems.length > 0 ? <span className="ms-1 text-[12px] font-medium text-fog">({historyItems.length})</span> : null}</h3>
        <div className="flex items-center gap-1">
          {historyItems.length > RECENT_CAP && (
            <button type="button" onClick={() => setShowAllRecent((v) => !v)} className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10">
              {showAllRecent ? localizedUi("Show less") : `View all (${historyItems.length})`}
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
              <Trans text={"Play all"} />
            </button>
          ) : null}
        </div>
      </div>
      {history.isLoading ? (
        <Quiet><Trans text={"Loading…"} /></Quiet>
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
            <p className="mt-2 px-1 text-[11px] text-fog"><PersianText text={"Showing"} /> {RECENT_CAP} latest of {historyItems.length}.</p>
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
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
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
    <div className={`group flex items-center gap-3 px-2.5 py-2 transition-colors hover:bg-hover/80 ${isCurrent ? "bg-accent/[0.04]" : ""}`}>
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
      <button type="button" onClick={() => void onPlay()} className="min-w-0 flex-1 text-start">
        <span className={`block truncate text-[14px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
          {track.title}
        </span>
        <span className="block truncate text-[12px] text-mist">
          {track.artist}
          {meta ? ` · ${meta}` : track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
        </span>
        {addedBy ? (
          <span className="mt-0.5 block truncate text-[10px] text-fog" data-added-by="">
            <PersianText text={"Added by"} /> {addedBy}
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
        title={translateStaticLabel("Add to queue")}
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
        aria-label={saved ? localizedUi("Remove from liked songs") : localizedUi("Save to liked songs")}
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
      <Trans text={"You're offline — search and streaming need a connection."} />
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
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-line/60 bg-panel/30 px-6 py-7 text-center">
      <span className="text-accent/60">{icon}</span>
      <p className="mt-2 max-w-56 text-[13px] leading-snug text-mist">{text}</p>
      {action ? (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-3 rounded-full bg-accent px-4 py-1.5 text-[12px] font-semibold text-white shadow-md transition-colors hover:scale-105 active:scale-95"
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
function PlayGlyph20() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}
function PauseGlyph20() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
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
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-fog rtl-mirror" aria-hidden="true">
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
