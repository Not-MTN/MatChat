"use client";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  playMusicBatch,
  playMusicTrack,
  useHistoryRecorder,
  useIsTrackSaved,
  useMusicProviders,
  useMusicSearch,
  usePlayHistory,
  useRecommendations,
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
 * Music — a mode of the main pane, not a route.
 *
 * Three tabs, music-app style:
 *   • Home      — greeting, Liked Songs hero, "Jump back in", "Made for you"
 *   • Search    — free catalogs (iTunes / Internet Archive / Jamendo when keyed)
 *   • Library   — Liked songs + Recently played, full lists
 *
 * Playback goes through the global player; leaving this surface never stops
 * the music. Catalog search needs outbound internet — when it can't be
 * reached the UI says so honestly and everything local (likes, history,
 * demo/shared files) keeps working.
 */
type Tab = "home" | "search" | "library";

export function MusicSurface({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("home");
  const [shareTrack, setShareTrack] = useState<MusicTrack | null>(null);
  const currentUserId = useCurrentUserId();

  useHistoryRecorder();

  const providers = useMusicProviders();
  const available = (providers.data?.providers ?? []).filter((p) => p.available);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas" data-music-surface="">
      <header className="shrink-0 border-b border-line bg-panel px-3 pb-0 pt-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[16px] font-bold leading-tight text-ink">Music</h1>
            <p className="truncate text-[11px] text-fog">
              {available.length > 0
                ? `${available.map((p) => p.label).join(" · ")}${available.some((p) => p.id === "jamendo") ? "" : " · Jamendo off"}`
                : "Free catalogs · no accounts, no keys"}
            </p>
          </div>
          <ProviderDot />
        </div>
        <TabBar tab={tab} onChange={setTab} />
      </header>

      {tab === "home" ? (
        <HomeTab onSearch={() => setTab("search")} />
      ) : tab === "search" ? (
        <SearchTab available={available} onShare={setShareTrack} />
      ) : (
        <LibraryTab onShare={setShareTrack} />
      )}

      <ShareTrackToChat
        open={!!shareTrack}
        track={shareTrack}
        onClose={() => setShareTrack(null)}
        currentUserId={currentUserId}
      />
    </div>
  );
}

/* ── tabs ─────────────────────────────────────────────────────────────────── */

function TabBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const tabs: [Tab, string][] = [
    ["home", "Home"],
    ["search", "Search"],
    ["library", "Library"],
  ];
  return (
    <div className="mt-2 flex gap-1" role="tablist" aria-label="Music sections">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => onChange(id)}
          className={`relative min-h-9 flex-1 rounded-t-lg px-3 text-[13px] font-semibold transition-colors touch-manipulation ${
            tab === id ? "text-ink" : "text-mist hover:text-ink"
          }`}
          data-music-tab={id}
        >
          {label}
          <span
            aria-hidden="true"
            className={`absolute inset-x-3 bottom-0 h-0.5 rounded-full transition-opacity ${
              tab === id ? "bg-accent opacity-100" : "opacity-0"
            }`}
          />
        </button>
      ))}
    </div>
  );
}

/** Catalog reachability dot — honest: green only when a live response says so. */
function ProviderDot() {
  const providers = useMusicProviders();
  const keyed = (providers.data?.providers ?? []).filter((p) => p.available);
  return (
    <span
      className="flex h-8 items-center gap-1.5 rounded-full bg-inset px-2.5"
      title={
        keyed.length
          ? `Catalogs on this server: ${keyed.map((p) => p.label).join(", ")}`
          : "Checking catalogs…"
      }
    >
      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
      <span className="text-[11px] font-semibold text-mist">{keyed.length || "…"}</span>
    </span>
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
  onSearch,
}: {
  onSearch: () => void;
}) {
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const recommend = useRecommendations();

  const liked = (saved.data?.items ?? []).map((r) => r.track);
  const recent = dedupe((history.data?.items ?? []).map((r) => r.track));

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingBottom: "calc(6rem + var(--mc-mini-player-h, 0px))" }}
    >
      <div className="px-4 pt-4">
        <h2 className="text-[22px] font-bold leading-tight text-ink">{greeting()}</h2>
        <p className="mt-0.5 text-[13px] text-mist">Pick up where you left off, or find something new.</p>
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
        loading={recommend.isLoading}
        count={recommend.data?.items.length ?? 0}
        onPlayAll={() => {
          const items = recommend.data?.items ?? [];
          if (items.length) void playMusicBatch(items.map((r) => r.track), 0, "search");
        }}
        empty={
          recommend.data && recommend.data.providerUnavailable ? (
            <OfflineHint />
          ) : (
            <EmptyHint icon={<SparkGlyph />} text="Play or like a few songs and your mix appears here." />
          )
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

      <p className="mt-6 px-4 text-center text-[11px] leading-snug text-fog">
        Previews courtesy of iTunes · full tracks from the Internet Archive
        {availableChipJamendo()}. MatChat never rehosts the audio — your browser
        streams it directly.
      </p>
    </div>
  );
}

function availableChipJamendo(): string {
  return " · Jamendo when JAMENDO_CLIENT_ID is set";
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
      className="group relative flex min-h-28 flex-col justify-between overflow-hidden rounded-2xl bg-gradient-to-br from-accent to-accent-strong p-3 text-left shadow-lg transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-60 disabled:hover:scale-100 touch-manipulation"
    >
      <span className="pointer-events-none absolute -right-4 -top-6 text-white/15" aria-hidden="true">
        <HeartGlyph size={92} filled />
      </span>
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-white">
        <HeartGlyph size={16} filled />
      </span>
      <span className="relative">
        <span className="block text-[14px] font-bold text-white">Liked Songs</span>
        <span className="block text-[11px] text-white/85">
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
      className="flex min-h-28 flex-col justify-between rounded-2xl border border-line bg-panel p-3 text-left transition-colors hover:bg-hover touch-manipulation"
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-inset text-accent">
        <ClockGlyph />
      </span>
      <span>
        <span className="block text-[14px] font-bold text-ink">Recently played</span>
        <span className="block text-[11px] text-mist">
          {loading ? "Loading…" : recent.length === 0 ? "Start listening" : `${recent.length} track${recent.length === 1 ? "" : "s"} · resume`}
        </span>
      </span>
    </button>
  );
}

/* ── shelf (horizontal cards) ─────────────────────────────────────────────── */

function Shelf({
  title,
  loading,
  count,
  onPlayAll,
  empty,
  children,
}: {
  title: string;
  loading?: boolean;
  count: number;
  onPlayAll?: () => void;
  empty?: React.ReactNode;
  children: React.ReactNode;
}) {
  const kids = React.Children.toArray(children);
  return (
    <section className="mt-6" data-shelf={title}>
      <div className="flex items-center justify-between px-4">
        <h3 className="text-[15px] font-bold text-ink">{title}</h3>
        {count > 1 && onPlayAll ? (
          <button
            type="button"
            onClick={() => {
              unlockAudio();
              onPlayAll();
            }}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
          >
            Play all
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
        className={`group relative block aspect-square w-full overflow-hidden rounded-xl border bg-panel-2 transition-all touch-manipulation ${
          isCurrent ? "border-accent/60 shadow-[0_0_0_1px_rgba(16,185,129,0.35)]" : "border-line hover:border-line-strong"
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
          <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-panel-2 to-elev text-accent/60">
            <MusicGlyph size={34} />
          </span>
        )}
        <span
          className={`absolute inset-0 flex items-end justify-between bg-gradient-to-t from-black/55 via-transparent to-transparent p-2 transition-opacity ${
            isCurrent ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
          }`}
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white shadow-lg">
            {playing ? <PauseMini /> : <PlayMini />}
          </span>
          {caption ? null : playing ? <Equalizer /> : null}
        </span>
      </button>
      <p className={`mt-1.5 truncate text-[13px] font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
        {track.title}
      </p>
      <p className="truncate text-[11px] text-mist">{caption || track.artist}</p>
    </div>
  );
}

/* ── Search ───────────────────────────────────────────────────────────────── */

const SUGGESTIONS = ["daft punk", "lo-fi beats", "jazz standards", "acoustic covers", "80s hits"];

function SearchTab({
  available,
  onShare,
}: {
  available: Array<{ id: string; label: string }>;
  onShare: (t: MusicTrack) => void;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [provider, setProvider] = useState<string>("all");
  /** Hide 30-second previews — only Archive/Jamendo/uploaded tracks play in full. */
  const [fullOnly, setFullOnly] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q.trim()), 300);
    return () => window.clearTimeout(id);
  }, [q]);

  const search = useMusicSearch(debounced, provider);
  const searching = debounced.length >= 2;
  const items = useMemo(
    () =>
      dedupe(search.data?.items ?? []).filter(
        (t) => !fullOnly || (t.provider !== "itunes" || !!t.sourceUrl)
      ),
    [search.data, fullOnly]
  );

  const chips: [string, string][] = [
    ["all", "All"],
    ...available.map((p) => [p.id, p.label] as [string, string]),
  ];

  const toggleFullOnly = () => {
    // A "full songs" filter over the preview-only iTunes catalog is always
    // empty — hop back to All instead of showing a guaranteed dead end.
    if (!fullOnly && provider === "itunes") setProvider("all");
    setFullOnly((v) => !v);
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      style={{ paddingBottom: "calc(6rem + var(--mc-mini-player-h, 0px))" }}
    >
      <div className="sticky top-0 z-10 border-b border-line bg-canvas/95 px-4 py-3 backdrop-blur-md">
        <input
          ref={inputRef}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Songs, artists, albums…"
          aria-label="Search music"
          className="mc-input w-full"
          autoFocus
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {chips.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setProvider(id)}
              aria-pressed={provider === id}
              className={`rounded-full px-3 py-1 text-[12px] font-semibold transition-colors ${
                provider === id
                  ? "bg-accent text-white"
                  : "bg-inset text-mist hover:bg-hover hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={toggleFullOnly}
            aria-pressed={fullOnly}
            data-full-only=""
            title="iTunes only licenses 30-second previews — Internet Archive and Jamendo have full tracks"
            className={`rounded-full px-3 py-1 text-[12px] font-semibold transition-colors ${
              fullOnly
                ? "bg-accent text-white"
                : "bg-inset text-mist hover:bg-hover hover:text-ink"
            }`}
          >
            Full songs only
          </button>
        </div>
      </div>

      <div className="px-4 py-3">
        {!searching ? (
          <div className="pt-2">
            <p className="text-[13px] text-mist">Search the free catalogs — try one of these:</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setQ(s);
                    inputRef.current?.focus();
                  }}
                  className="rounded-full border border-line bg-panel px-3 py-1.5 text-[12px] font-medium text-ink transition-colors hover:bg-hover"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : search.isLoading ? (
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
        ) : search.isError ? (
          <OfflineHint />
        ) : items.length === 0 ? (
          <Quiet>
            {search.data?.providerUnavailable
              ? "Catalog can't be reached from this network right now."
              : fullOnly
                ? "No full-length matches. Switch “Full songs only” off to see 30-second previews too."
                : "No matches. Try a different spelling or switch provider."}
          </Quiet>
        ) : (
          <TrackList items={items} source="search" onShare={onShare} />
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

function LibraryTab({ onShare }: { onShare: (t: MusicTrack) => void }) {
  const saved = useSavedTracks();
  const history = usePlayHistory();
  const liked = (saved.data?.items ?? []).map((r) => r.track);

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      style={{ paddingBottom: "calc(6rem + var(--mc-mini-player-h, 0px))" }}
    >
      {/* Liked songs header */}
      <div className="mb-4 overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-panel to-panel-2">
        <div className="flex items-center gap-3 p-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-accent-strong text-white shadow-lg">
            <HeartGlyph size={26} filled />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[17px] font-bold text-ink">Liked Songs</h3>
            <p className="text-[12px] text-mist">
              {saved.isLoading ? "Loading…" : `${liked.length} song${liked.length === 1 ? "" : "s"}`}
            </p>
          </div>
          {liked.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                void playMusicBatch(liked, 0, "library");
              }}
              onPointerDown={() => unlockAudio()}
              data-play-all=""
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-lg transition-transform hover:scale-105 active:scale-95"
              aria-label={`Play ${liked.length} liked songs`}
            >
              <PlayMini />
            </button>
          ) : null}
        </div>
      </div>

      {saved.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : liked.length === 0 ? (
        <EmptyHint
          icon={<HeartGlyph size={22} />}
          text="Songs you heart live here — on every device, in every chat."
        />
      ) : (
        <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
          {liked.map((t, i) => (
            <li key={`${t.provider}:${t.trackId}`} className={i > 0 ? "border-t border-line" : ""}>
              <TrackRow track={t} source="library" queue={liked} index={i} onShare={onShare} />
            </li>
          ))}
        </ul>
      )}

      <div className="mb-2 mt-7 flex items-center justify-between px-1">
        <h3 className="text-[15px] font-bold text-ink">Recently played</h3>
        {(history.data?.items.length ?? 0) > 1 ? (
          <button
            type="button"
            onClick={() => {
              const items = dedupe((history.data?.items ?? []).map((r) => r.track));
              if (items.length) void playMusicBatch(items, 0, "library");
            }}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-accent hover:bg-accent/10"
          >
            Play all
          </button>
        ) : null}
      </div>
      {history.isLoading ? (
        <Quiet>Loading…</Quiet>
      ) : (history.data?.items.length ?? 0) === 0 ? (
        <EmptyHint
          icon={<ClockGlyph />}
          text="Play anything and it shows up here — your history, only yours."
        />
      ) : (
        <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
          {(history.data?.items ?? []).map((r, i) => (
            <li key={r.id} className={i > 0 ? "border-t border-line" : ""}>
              <TrackRow
                track={r.track}
                source="library"
                onShare={onShare}
                meta={timeAgo(r.playedAt)}
              />
            </li>
          ))}
        </ul>
      )}

      <p className="mt-6 px-1 text-center text-[11px] leading-snug text-fog">
        Likes and history are per-account and stored server-side — they follow you
        across devices. Playback streams from the provider.
      </p>
    </div>
  );
}

/* ── shared row list ──────────────────────────────────────────────────────── */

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

function TrackList({
  items,
  source,
  onShare,
}: {
  items: MusicTrack[];
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
}) {
  const unique = useMemo(() => dedupe(items), [items]);
  return (
    <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
      {unique.map((t, i) => (
        <li key={`${t.provider}:${t.trackId}`} className={i > 0 ? "border-t border-line" : ""}>
          <TrackRow track={t} source={source} onShare={onShare} queue={unique} index={i} />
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
}: {
  track: MusicTrack;
  source: "search" | "library";
  onShare?: (t: MusicTrack) => void;
  queue?: MusicTrack[];
  index?: number;
  meta?: string;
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
    <div className="group flex items-center gap-3 px-2.5 py-2 transition-colors hover:bg-hover">
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        disabled={noPreview}
        aria-label={playing ? "Pause" : noPreview ? "No preview available" : `Play ${track.title}`}
        className="relative shrink-0 touch-manipulation"
      >
        <Artwork track={track} size={48} className={isCurrent ? "ring-1 ring-accent/60" : ""} />
        <span
          className={`absolute inset-0 flex items-center justify-center rounded-md bg-black/40 text-white transition-opacity ${
            playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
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
          {meta ? ` · ${meta}` : track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
          {noPreview
            ? " · no preview"
            : track.provider === "itunes"
              ? " · 30s preview"
              : track.provider === "archive" || track.provider === "jamendo"
                ? " · full track"
                : ""}
        </span>
      </button>
      {playing ? <Equalizer /> : null}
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
        aria-label={saved ? "Remove from liked songs" : "Save to liked songs"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          saved ? "text-accent" : "text-fog hover:bg-hover hover:text-ink"
        }`}
        data-like-toggle=""
      >
        <HeartGlyph size={18} filled={saved} />
      </button>
    </div>
  );
}

/* ── honest states ────────────────────────────────────────────────────────── */

export function OfflineHint() {
  return (
    <div className="rounded-2xl border border-line bg-panel p-4">
      <p className="text-[13px] font-semibold text-ink">Catalogs can&apos;t be reached from this network</p>
      <p className="mt-1.5 text-[12px] leading-relaxed text-mist">
        Search and streaming pull from <b className="font-semibold text-ink">iTunes</b> and the{" "}
        <b className="font-semibold text-ink">Internet Archive</b> — both are free and need no API key.
        Adding <b className="font-semibold text-ink">Jamendo</b> only takes one environment variable:{" "}
        <code className="rounded bg-inset px-1 py-0.5 text-[11px]">JAMENDO_CLIENT_ID</code>.
      </p>
      <p className="mt-1.5 text-[12px] text-mist">
        Liked songs, history and demo/shared files don&apos;t need the network — they keep working.
      </p>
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
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-line bg-panel/50 px-6 py-7 text-center">
      <span className="text-accent/70">{icon}</span>
      <p className="mt-2 max-w-56 text-[13px] leading-snug text-mist">{text}</p>
      {action ? (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-3 rounded-full bg-accent px-4 py-1.5 text-[12px] font-semibold text-white transition-transform hover:scale-105 active:scale-95"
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

/* ── glyphs & bits ────────────────────────────────────────────────────────── */

/** Tiny 3-bar equalizer for "this is the playing track". */
function Equalizer() {
  return (
    <span className="flex h-3.5 items-end gap-[2px]" aria-hidden="true">
      <style>{`@keyframes mc-eq{0%,100%{height:30%}50%{height:100%}}`}</style>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-accent"
          style={{ animation: `mc-eq ${0.7 + i * 0.18}s ease-in-out ${i * 0.12}s infinite`, height: "60%" }}
        />
      ))}
    </span>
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
function HeartGlyph({ size = 18, filled }: { size?: number; filled?: boolean }) {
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
function MusicGlyph({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}
