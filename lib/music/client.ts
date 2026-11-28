"use client";
/**
 * Client helpers for the music layer: TanStack keys, resolve-and-play, history
 * recording with a ≥30 s throttle, save toggle.
 *
 * All music queries live under ["music", …]. SSE/chat invalidation must never
 * touch these keys and vice versa.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import {
  play as enginePlay,
  playQueue as enginePlayQueue,
  usePlayerState,
  type MusicTrack,
  type PlayerSource,
} from "@/lib/player";
import type { CatalogSong } from "@/lib/music/song-track";
import type { Capability, PlatformRole } from "@/lib/platform-roles";

export type { CatalogSong };

export const musicKeys = {
  all: ["music"] as const,
  search: (provider: string, q: string) => ["music", "search", provider, q] as const,
  saved: ["music", "saved"] as const,
  savedOne: (provider: string, trackId: string) =>
    ["music", "saved", provider, trackId] as const,
  history: ["music", "history"] as const,
  recommend: ["music", "recommend"] as const,
  access: ["music", "access"] as const,
  catalog: (q: string) => ["music", "catalog", q] as const,
  playlists: ["music", "playlists"] as const,
  playlist: (id: string) => ["music", "playlists", id] as const,
  stats: (range: string) => ["music", "stats", range] as const,
  artist: (name: string) => ["music", "artist", name.toLowerCase()] as const,
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export function useMusicSearch(q: string, provider: string = "all") {
  const trimmed = q.trim();
  return useQuery({
    queryKey: musicKeys.search(provider, trimmed),
    enabled: trimmed.length >= 2,
    staleTime: 8 * 60 * 1000,
    queryFn: () =>
      json<{
        items: MusicTrack[];
        provider: string;
        live: boolean;
        providerUnavailable?: boolean;
      }>(
        `/api/music/search?q=${encodeURIComponent(trimmed)}&provider=${encodeURIComponent(provider)}&limit=30`
      ),
  });
}

export function useSavedTracks() {
  return useQuery({
    queryKey: musicKeys.saved,
    staleTime: 0,
    queryFn: () =>
      json<{ items: Array<{ id: string; track: MusicTrack; createdAt: string }> }>(
        "/api/music/saved"
      ),
  });
}

export function usePlayHistory() {
  return useQuery({
    queryKey: musicKeys.history,
    staleTime: 0,
    queryFn: () =>
      json<{ items: Array<{ id: string; track: MusicTrack; playedAt: string }> }>(
        "/api/music/history?limit=100"
      ),
  });
}

/**
 * "Made for you" — personalised from the caller's plays + likes, each item
 * carrying its own reason string. Revalidated when the library or history
 * changes (a new like can literally change the shelf).
 */
export function useRecommendations(enabled = true) {
  return useQuery({
    queryKey: musicKeys.recommend,
    enabled,
    staleTime: 15 * 60 * 1000,
    refetchOnWindowFocus: false,
    queryFn: () =>
      json<{
        items: Array<{ track: MusicTrack; reason: string; song?: CatalogSong }>;
        live: boolean;
        mode: "ai" | "smart";
      }>("/api/music/recommend"),
  });
}

/**
 * What this account can do with the library, plus catalog size and AI status.
 *
 * `capabilities` is the list to render from; `admin` remains as the "can write the
 * catalog at all" shorthand the surface already used. Neither authorizes anything —
 * the routes re-read the role on every request (see app/api/music/access).
 */
export function useMusicAccess() {
  return useQuery({
    queryKey: musicKeys.access,
    staleTime: 5 * 60 * 1000,
    queryFn: () =>
      json<{
        role: PlatformRole;
        capabilities: Capability[];
        admin: boolean;
        owner: boolean;
        counts: { songs: number; playlists: number };
        ai: { configured: boolean; model: string | null };
      }>("/api/music/access"),
  });
}

/** The admin-curated catalog. Empty q = browse newest. */
export function useCatalogSearch(q: string, enabled = true) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: musicKeys.catalog(trimmed),
    enabled: enabled && trimmed.length >= 2,
    staleTime: 60 * 1000,
    queryFn: () =>
      json<{ items: CatalogSong[] }>(
        `/api/music/songs?q=${encodeURIComponent(trimmed)}&limit=50`
      ),
  });
}

/** Server-sorted keyset pages: filters and sorting cover the entire catalog. */
export function useCatalogPages(q: string, genre: string, sort: "recent" | "title" | "artist" | "album") {
  return useInfiniteQuery({
    queryKey: ["music", "catalog", "pages", q, genre, sort],
    initialPageParam: null as string | null,
    staleTime: 60_000,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ paged: "1", q, genre, sort, limit: "50" });
      if (pageParam) params.set("cursor", pageParam);
      return json<{ items: CatalogSong[]; nextCursor: string | null }>(`/api/music/songs?${params}`);
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** Browse newest when there is no query (Library "All songs"). */
export function useCatalogBrowse(enabled = true) {
  return useQuery({
    queryKey: musicKeys.catalog(""),
    enabled,
    staleTime: 60 * 1000,
    queryFn: () => json<{ items: CatalogSong[] }>("/api/music/songs?limit=200"),
  });
}

export type PlaylistVisibility = "public" | "private" | "collaborative";

export type PlaylistSummary = {
  id: string;
  title: string;
  description: string | null;
  origin: string;
  visibility?: PlaylistVisibility;
  chatId?: string | null;
  songCount: number;
  coverUrl: string | null;
  mosaicCovers?: string[];
  createdBy: string;
  /** The creator's public credit (staff nickname / display name) — "by …". */
  createdByLabel: string | null;
  createdAt: string;
};

export type PlaylistDetail = PlaylistSummary & { songs: CatalogSong[] };

export function usePlaylists(enabled = true) {
  return useQuery({
    queryKey: musicKeys.playlists,
    enabled,
    staleTime: 30 * 1000,
    queryFn: () =>
      json<{
        items: PlaylistSummary[];
        myPlaylists?: PlaylistSummary[];
        counts: { songs: number; playlists: number };
      }>("/api/music/playlists"),
  });
}

export function usePlaylist(id: string | null) {
  return useQuery({
    queryKey: id ? musicKeys.playlist(id) : ["music", "playlists", "none"],
    enabled: !!id,
    staleTime: 30 * 1000,
    queryFn: () => json<{ playlist: PlaylistDetail }>(`/api/music/playlists/${id}`),
  });
}

function invalidateCatalog(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ["music", "catalog"] });
  void qc.invalidateQueries({ queryKey: musicKeys.playlists });
  void qc.invalidateQueries({ queryKey: musicKeys.access });
}

export function useCreateSong() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: Record<string, unknown>) =>
      json<{ song: CatalogSong }>("/api/music/songs", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useCreateSongsBatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (inputs: Record<string, unknown>[]) =>
      json<{ songs: CatalogSong[]; errors: { index: number; error: string }[] }>("/api/music/songs/batch", {
        method: "POST",
        body: JSON.stringify({ songs: inputs }),
      }),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useDeleteSong() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      json<{ removed: boolean }>(`/api/music/songs/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useCreatePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      title: string;
      description?: string;
      songIds?: string[];
      origin?: "manual" | "ai" | "user";
      visibility?: PlaylistVisibility;
      chatId?: string | null;
      coverUrl?: string | null;
    }) =>
      json<{ playlist: PlaylistDetail }>("/api/music/playlists", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useAiPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (prompt: string) =>
      json<{ playlist: PlaylistDetail; mode: "ai" | "smart" }>(
        "/api/music/ai/playlist",
        { method: "POST", body: JSON.stringify({ prompt }) }
      ),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useUpdatePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      title?: string;
      description?: string | null;
      visibility?: PlaylistVisibility;
      coverUrl?: string | null;
    }) =>
      json<{ playlist: PlaylistDetail }>(`/api/music/playlists/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: input.title,
          description: input.description,
          visibility: input.visibility,
          coverUrl: input.coverUrl,
        }),
      }),
    onSuccess: (_data, input) => {
      void qc.invalidateQueries({ queryKey: musicKeys.playlists });
      if (input.id) void qc.invalidateQueries({ queryKey: musicKeys.playlist(input.id) });
    },
  });
}

export function usePlaylistSongsOp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string } & ({ op: "add" | "remove" | "reorder"; songIds: string[] } | { op: "move"; songId: string; neighborId: string; direction: "up" | "down" })) =>
      json<{ playlist: PlaylistDetail }>(`/api/music/playlists/${input.id}`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSettled: (_data, _error, input) => {
      void qc.invalidateQueries({ queryKey: musicKeys.playlists });
      void qc.invalidateQueries({ queryKey: musicKeys.playlist(input.id) });
    },
  });
}

export function useUpdateSongMetadata() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; title: string; artist: string; album: string; genre: string | null; year: number | null;
      trackNumber?: number | null;
      /** Enrichment (analysis backfill, lyrics) — derived metadata. */
      bpm?: number | null; musicalKey?: string | null; syncedLyrics?: string | null;
      waveformPeaks?: number[] | null; audioSha256?: string | null;
      /** Verified cover replacement (upload pipeline first, PATCH re-checks it). */
      artworkUrl?: string; artworkKey?: string;
    }) =>
      json<{ song: CatalogSong }>(`/api/music/songs/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: musicKeys.all }); },
  });
}

export function useDeletePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      json<{ removed: boolean }>(`/api/music/playlists/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateCatalog(qc),
  });
}

export function useIsTrackSaved(track: Pick<MusicTrack, "provider" | "trackId"> | null) {
  return useQuery({
    queryKey: track
      ? musicKeys.savedOne(track.provider, track.trackId)
      : ["music", "saved", "none"],
    enabled: !!track,
    staleTime: 30_000,
    queryFn: async () => {
      if (!track) return { saved: false };
      return json<{ saved: boolean }>(
        `/api/music/saved?provider=${encodeURIComponent(track.provider)}&trackId=${encodeURIComponent(track.trackId)}`
      );
    },
  });
}

export function useSaveTrack() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (track: MusicTrack) =>
      json<{ saved: true; id: string; created: boolean }>("/api/music/saved", {
        method: "POST",
        body: JSON.stringify(track),
      }),
    onSuccess: (_data, track) => {
      void qc.invalidateQueries({ queryKey: musicKeys.saved });
      void qc.invalidateQueries({
        queryKey: musicKeys.savedOne(track.provider, track.trackId),
      });
      // The recommender seeds from likes — keep the shelf honest after a toggle.
      void qc.invalidateQueries({ queryKey: musicKeys.recommend });
    },
  });
}

export function useUnsaveTrack() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (track: Pick<MusicTrack, "provider" | "trackId">) =>
      json<{ removed: boolean }>(
        `/api/music/saved?provider=${encodeURIComponent(track.provider)}&trackId=${encodeURIComponent(track.trackId)}`,
        { method: "DELETE" }
      ),
    onSuccess: (_data, track) => {
      void qc.invalidateQueries({ queryKey: musicKeys.saved });
      void qc.invalidateQueries({
        queryKey: musicKeys.savedOne(track.provider, track.trackId),
      });
      void qc.invalidateQueries({ queryKey: musicKeys.recommend });
    },
  });
}

/**
 * Resolve a provider track to a playable URL (server verifies identity), then
 * hand it to the global engine. matchat tracks already carry sourceUrl.
 */
export async function playMusicTrack(
  track: MusicTrack,
  source: PlayerSource = "search",
  snippetRange?: { startMs: number; endMs: number } | null
): Promise<void> {
  const withClip = (t: MusicTrack): MusicTrack =>
    snippetRange ? { ...t, clipStopAtMs: snippetRange.endMs } : t;
  const startMs = snippetRange?.startMs;

  if (track.provider === "matchat") {
    await enginePlay(withClip(track), startMs, source);
    return;
  }
  // Prefer a durable sourceUrl (archive/jamendo); otherwise resolve a fresh preview.
  if (track.sourceUrl) {
    await enginePlay(withClip(track), startMs, source);
    return;
  }
  try {
    const resolved = await json<{
      url: string;
      kind: "preview" | "full";
      expiresAt: string | null;
      attribution?: string;
    }>("/api/music/resolve", {
      method: "POST",
      body: JSON.stringify({ provider: track.provider, trackId: track.trackId }),
    });
    const playable: MusicTrack = {
      ...track,
      ...(resolved.kind === "full"
        ? { sourceUrl: resolved.url }
        : { previewUrl: resolved.url }),
      attribution: resolved.attribution ?? track.attribution,
    };
    await enginePlay(withClip(playable), startMs, source);
  } catch {
    // Fall through to whatever URL the snapshot already has.
    await enginePlay(withClip(track), startMs, source);
  }
}

export type HeavyRotationItem = {
  contact: {
    id: string;
    name: string;
    username: string;
    image: string | null;
    emojiStatus?: { emoji?: string; text?: string } | null;
  };
  playsLast7d: number;
  lastPlayedAt: string;
  track: MusicTrack;
};

export function useHeavyRotation(enabled = true) {
  return useQuery({
    queryKey: ["music", "heavy-rotation"] as const,
    enabled,
    staleTime: 60_000,
    queryFn: () => json<{ items: HeavyRotationItem[] }>("/api/music/heavy-rotation"),
  });
}

export type GroupMixtapeGroup = {
  chatId: string;
  title: string;
  image: string | null;
  trackCount: number;
  tracks: Array<MusicTrack & { sharedById: string; sharedAt: string }>;
};

export function useGroupMixtapes(enabled = true) {
  return useQuery({
    queryKey: ["music", "group-mixtapes"] as const,
    enabled,
    staleTime: 60_000,
    queryFn: () => json<{ groups: GroupMixtapeGroup[] }>("/api/music/group-mixtape"),
  });
}

/**
 * Resolve each track (best-effort) then hand the batch to the engine as a queue.
 * Failures on individual resolves keep the original snapshot URL.
 */
export async function playMusicBatch(
  tracks: MusicTrack[],
  startIndex = 0,
  source: PlayerSource = "queue"
): Promise<void> {
  if (tracks.length === 0) return;
  const resolved: MusicTrack[] = [];
  for (const t of tracks) {
    if (t.provider === "matchat" || t.sourceUrl || t.previewUrl) {
      resolved.push(t);
      continue;
    }
    try {
      const r = await json<{
        url: string;
        kind: "preview" | "full";
        attribution?: string;
      }>("/api/music/resolve", {
        method: "POST",
        body: JSON.stringify({ provider: t.provider, trackId: t.trackId }),
      });
      resolved.push({
        ...t,
        ...(r.kind === "full" ? { sourceUrl: r.url } : { previewUrl: r.url }),
        attribution: r.attribution ?? t.attribution,
      });
    } catch {
      resolved.push(t);
    }
  }
  const start = Math.max(0, Math.min(startIndex, resolved.length - 1));
  await enginePlayQueue(resolved, start, source);
}

const HISTORY_MIN_MS = 30_000;

/**
 * Records a play once the current track has been listening ≥30 s, or on end.
 * Honours historyEnabled server-side; client just avoids spamming.
 */
export function useHistoryRecorder() {
  const state = usePlayerState();
  const lastSent = useRef<string | null>(null);
  const startedAt = useRef<number>(0);
  const sentForKey = useRef<string | null>(null);
  const qc = useQueryClient();

  const track = state.current;
  const status = state.status;
  const trackKey = track ? `${track.provider}:${track.trackId}` : null;

  // Reset bookkeeping when the identity changes.
  useEffect(() => {
    startedAt.current = Date.now();
    lastSent.current = null;
    sentForKey.current = null;
  }, [trackKey]);

  useEffect(() => {
    if (!track || !trackKey) return;
    if (status === "playing" && !startedAt.current) startedAt.current = Date.now();

    const elapsed = startedAt.current ? Date.now() - startedAt.current : 0;
    if (elapsed < 1_000) return;
    if (sentForKey.current === trackKey) return;

    // Send on end/pause after real listening, or once 30 s of play has accrued.
    const ended = status === "paused" || status === "idle" || status === "error";
    if (status === "playing" && elapsed < HISTORY_MIN_MS) return;
    if (!ended && elapsed < HISTORY_MIN_MS) return;

    sentForKey.current = trackKey;
    lastSent.current = trackKey;
    const body = track;
    void fetch("/api/music/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(() => {
        void qc.invalidateQueries({ queryKey: musicKeys.history });
        // New plays = new seeds. Cheap: the recommend query is rarely mounted.
        void qc.invalidateQueries({ queryKey: musicKeys.recommend });
      })
      .catch(() => {
        /* history is best-effort */
      });
  }, [track, trackKey, status, qc]);
}

/** Convenience: toggle save. */
export function useToggleSave() {
  const save = useSaveTrack();
  const unsave = useUnsaveTrack();
  return useCallback(
    async (track: MusicTrack, currentlySaved: boolean) => {
      if (currentlySaved) await unsave.mutateAsync(track);
      else await save.mutateAsync(track);
    },
    [save, unsave]
  );
}

export type ListeningStatsDto = {
  range: "7d" | "30d" | "all";
  totalPlays: number;
  estimatedMinutes: number;
  uniqueTracks: number;
  uniqueArtists: number;
  savedCount: number;
  currentStreakDays: number;
  bestStreakDays: number;
  personality: { title: string; subtitle: string };
  topTracks: { track: MusicTrack; playCount: number }[];
  topArtists: { artist: string; playCount: number; artworkUrl: string | null }[];
  hourlyDistribution: number[];
};

export function useMusicStats(range: "7d" | "30d" | "all" = "30d", enabled = true) {
  return useQuery({
    queryKey: musicKeys.stats(range),
    enabled,
    staleTime: 60 * 1000,
    queryFn: () =>
      json<{ stats: ListeningStatsDto }>(`/api/music/stats?range=${encodeURIComponent(range)}`),
  });
}

export type ArtistProfileDto = {
  artist: string;
  heroArtworkUrl: string | null;
  totalSongs: number;
  totalPlays: number;
  genres: string[];
  topSongs: CatalogSong[];
  albums: {
    title: string;
    year: number | null;
    artworkUrl: string;
    songs: CatalogSong[];
  }[];
  relatedArtists: {
    artist: string;
    artworkUrl: string;
    songCount: number;
    genre: string | null;
  }[];
};

export function useArtistProfile(artistName: string | null) {
  const trimmed = artistName?.trim() ?? "";
  return useQuery({
    queryKey: musicKeys.artist(trimmed),
    enabled: trimmed.length > 0,
    staleTime: 60 * 1000,
    queryFn: () =>
      json<{ artist: ArtistProfileDto }>(
        `/api/music/artists?name=${encodeURIComponent(trimmed)}`
      ),
  });
}

export async function startSmartRadio(seed: {
  artist?: string;
  genre?: string;
  seedTrack?: MusicTrack;
}): Promise<boolean> {
  const params = new URLSearchParams({ radio: "1" });
  if (seed.artist) params.set("artist", seed.artist);
  if (seed.genre) params.set("genre", seed.genre);
  if (seed.seedTrack?.provider === "matchat") {
    params.set("exclude", seed.seedTrack.trackId);
  }
  const data = await json<{ tracks: MusicTrack[] }>(
    `/api/music/artists?${params.toString()}`
  );
  const queue = seed.seedTrack ? [seed.seedTrack, ...data.tracks] : data.tracks;
  if (queue.length === 0) return false;
  await playMusicBatch(queue, 0, "queue");
  return true;
}

