import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { musicPlayHistory, musicSavedTracks, musicSongs } from "@/db/schema";
import { snapshotToTrack, type MusicSnapshot } from "@/lib/music/providers";
import { searchSongs, songToTrack, type CatalogSong } from "@/lib/music/catalog";
import type { MusicProvider, MusicTrack } from "@/lib/player";

export type StatsRange = "7d" | "30d" | "all";

export type ListeningStats = {
  range: StatsRange;
  totalPlays: number;
  estimatedMinutes: number;
  uniqueTracks: number;
  uniqueArtists: number;
  savedCount: number;
  currentStreakDays: number;
  bestStreakDays: number;
  personality: {
    title: string;
    subtitle: string;
  };
  topTracks: {
    track: MusicTrack;
    playCount: number;
  }[];
  topArtists: {
    artist: string;
    playCount: number;
    artworkUrl: string | null;
  }[];
  hourlyDistribution: number[];
};

function asProvider(p: string): MusicProvider {
  if (p === "itunes" || p === "archive" || p === "jamendo" || p === "matchat") return p;
  return "itunes";
}

function historyRowToTrack(provider: string, trackId: string, snapshot: unknown): MusicTrack {
  const snap = (snapshot && typeof snapshot === "object" ? snapshot : {}) as MusicSnapshot;
  return snapshotToTrack(asProvider(provider), trackId, {
    title: typeof snap.title === "string" ? snap.title : "Unknown title",
    artist: typeof snap.artist === "string" ? snap.artist : "Unknown artist",
    album: typeof snap.album === "string" ? snap.album : undefined,
    artworkUrl: typeof snap.artworkUrl === "string" ? snap.artworkUrl : undefined,
    previewUrl: typeof snap.previewUrl === "string" ? snap.previewUrl : undefined,
    durationMs: typeof snap.durationMs === "number" ? snap.durationMs : undefined,
    sourceUrl: typeof snap.sourceUrl === "string" ? snap.sourceUrl : undefined,
    license: typeof snap.license === "string" ? snap.license : undefined,
    attribution: typeof snap.attribution === "string" ? snap.attribution : undefined,
  });
}

function computeStreaks(daysSortedDesc: string[]): { current: number; best: number } {
  if (daysSortedDesc.length === 0) return { current: 0, best: 0 };
  const unique = Array.from(new Set(daysSortedDesc)).sort().reverse();
  const toEpochDay = (isoDay: string) =>
    Math.floor(Date.parse(`${isoDay}T00:00:00Z`) / 86_400_000);

  const today = toEpochDay(new Date().toISOString().slice(0, 10));
  const mostRecent = toEpochDay(unique[0]!);

  let best = 1;
  let run = 1;
  for (let i = 1; i < unique.length; i++) {
    const prev = toEpochDay(unique[i - 1]!);
    const cur = toEpochDay(unique[i]!);
    if (prev - cur === 1) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }

  let current = 0;
  if (today - mostRecent <= 1) {
    current = 1;
    for (let i = 1; i < unique.length; i++) {
      const prev = toEpochDay(unique[i - 1]!);
      const cur = toEpochDay(unique[i]!);
      if (prev - cur === 1) current += 1;
      else break;
    }
  }

  return { current, best };
}

function derivePersonality(
  hourly: number[],
  totalPlays: number,
  uniqueTracks: number
): { title: string; subtitle: string } {
  if (totalPlays === 0) {
    return {
      title: "Fresh Frequency",
      subtitle: "Press play on any song to start building your MatChat soundscape.",
    };
  }
  let peakHour = 0;
  for (let h = 1; h < 24; h++) {
    if ((hourly[h] ?? 0) > (hourly[peakHour] ?? 0)) peakHour = h;
  }
  const diversityRatio = uniqueTracks / Math.max(1, totalPlays);
  if (peakHour >= 22 || peakHour < 4) {
    return {
      title: "Midnight Synthesizer",
      subtitle: "Your headphones come alive late at night when the chat goes quiet.",
    };
  }
  if (peakHour >= 5 && peakHour < 11) {
    return {
      title: "Daybreak Explorer",
      subtitle: "You set the tone early — crisp morning queues and high momentum.",
    };
  }
  if (diversityRatio >= 0.72 && totalPlays >= 6) {
    return {
      title: "Crate Digger",
      subtitle: "Always hunting fresh cuts — you rarely spin the same song twice.",
    };
  }
  if (diversityRatio < 0.38 && totalPlays >= 6) {
    return {
      title: "On-Repeat Devotee",
      subtitle: "When a song hits right, you lock it in and let it own the week.",
    };
  }
  return {
    title: "Golden-Hour Curator",
    subtitle: "Balanced taste across artists, moods, and afternoon sessions.",
  };
}

export async function getUserListeningStats(
  db: Db,
  userId: string,
  range: StatsRange = "30d"
): Promise<ListeningStats> {
  const cutoff =
    range === "7d"
      ? new Date(Date.now() - 7 * 86_400_000)
      : range === "30d"
        ? new Date(Date.now() - 30 * 86_400_000)
        : null;

  const whereClause = cutoff
    ? and(eq(musicPlayHistory.userId, userId), gte(musicPlayHistory.playedAt, cutoff))
    : eq(musicPlayHistory.userId, userId);

  const [historyRows, savedRow] = await Promise.all([
    db
      .select({
        provider: musicPlayHistory.provider,
        trackId: musicPlayHistory.trackId,
        snapshot: musicPlayHistory.snapshot,
        playedAt: musicPlayHistory.playedAt,
      })
      .from(musicPlayHistory)
      .where(whereClause)
      .orderBy(desc(musicPlayHistory.playedAt))
      .limit(2000),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(musicSavedTracks)
      .where(eq(musicSavedTracks.userId, userId)),
  ]);

  const trackCounts = new Map<string, { track: MusicTrack; count: number }>();
  const artistCounts = new Map<
    string,
    { artist: string; count: number; artworkUrl: string | null }
  >();
  const hourly = Array.from({ length: 24 }, () => 0);
  const playDays: string[] = [];
  let totalDurationMs = 0;

  for (const row of historyRows) {
    const track = historyRowToTrack(row.provider, row.trackId, row.snapshot);
    const key = `${track.provider}:${track.trackId}`;
    const existing = trackCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      trackCounts.set(key, { track, count: 1 });
    }

    const artistKey = track.artist.trim().toLowerCase();
    const existingArtist = artistCounts.get(artistKey);
    if (existingArtist) {
      existingArtist.count += 1;
      if (!existingArtist.artworkUrl && track.artworkUrl) {
        existingArtist.artworkUrl = track.artworkUrl;
      }
    } else {
      artistCounts.set(artistKey, {
        artist: track.artist.trim(),
        count: 1,
        artworkUrl: track.artworkUrl ?? null,
      });
    }

    totalDurationMs +=
      track.durationMs && track.durationMs > 0 ? track.durationMs : 195_000;
    const hour = row.playedAt.getUTCHours();
    hourly[hour] = (hourly[hour] ?? 0) + 1;
    playDays.push(row.playedAt.toISOString().slice(0, 10));
  }

  const totalPlays = historyRows.length;
  const uniqueTracks = trackCounts.size;
  const uniqueArtists = artistCounts.size;
  const streaks = computeStreaks(playDays);

  const topTracks = [...trackCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((x) => ({ track: x.track, playCount: x.count }));

  const topArtists = [...artistCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((x) => ({
      artist: x.artist,
      playCount: x.count,
      artworkUrl: x.artworkUrl,
    }));

  return {
    range,
    totalPlays,
    estimatedMinutes: Math.max(
      totalPlays > 0 ? 1 : 0,
      Math.round(totalDurationMs / 60_000)
    ),
    uniqueTracks,
    uniqueArtists,
    savedCount: Number(savedRow[0]?.count ?? 0),
    currentStreakDays: streaks.current,
    bestStreakDays: streaks.best,
    personality: derivePersonality(hourly, totalPlays, uniqueTracks),
    topTracks,
    topArtists,
    hourlyDistribution: hourly,
  };
}

export type ArtistAlbumGroup = {
  title: string;
  year: number | null;
  artworkUrl: string;
  songs: CatalogSong[];
};

export type RelatedArtistItem = {
  artist: string;
  artworkUrl: string;
  songCount: number;
  genre: string | null;
};

export type ArtistProfile = {
  artist: string;
  heroArtworkUrl: string | null;
  totalSongs: number;
  totalPlays: number;
  genres: string[];
  topSongs: CatalogSong[];
  albums: ArtistAlbumGroup[];
  relatedArtists: RelatedArtistItem[];
};

export async function getArtistProfile(
  db: Db,
  artistQuery: string
): Promise<ArtistProfile | null> {
  const trimmed = artistQuery.trim();
  if (!trimmed) return null;

  const [exactRows, catalogPool] = await Promise.all([
    db
      .select({ id: musicSongs.id })
      .from(musicSongs)
      .where(eq(musicSongs.artist, trimmed))
      .limit(100),
    searchSongs(db, "", 200),
  ]);

  const lower = trimmed.toLowerCase();
  const exactSet = new Set(exactRows.map((r) => r.id));
  const artistSongs = catalogPool.filter(
    (s) => exactSet.has(s.id) || s.artist.trim().toLowerCase() === lower
  );
  if (artistSongs.length === 0) return null;

  const canonicalName = artistSongs[0]!.artist;
  const topSongs = [...artistSongs].sort((a, b) => b.plays - a.plays);
  const totalPlays = artistSongs.reduce((acc, s) => acc + (s.plays ?? 0), 0);
  const genres: string[] = Array.from(
    new Set(
      artistSongs
        .map((s) => s.genre?.trim())
        .filter((g): g is string => typeof g === "string" && g.length > 0)
    )
  );

  const albumMap = new Map<string, ArtistAlbumGroup>();
  for (const s of artistSongs) {
    const key = s.album.trim().toLowerCase();
    const existing = albumMap.get(key);
    if (existing) {
      existing.songs.push(s);
      if (!existing.year && s.year) existing.year = s.year;
    } else {
      albumMap.get(key, );
      albumMap.set(key, {
        title: s.album,
        year: s.year ?? null,
        artworkUrl: s.artworkUrl,
        songs: [s],
      });
    }
  }
  const albums = [...albumMap.values()].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));

  const genreSet = new Set(genres.map((g) => g.toLowerCase()));
  const otherArtistsMap = new Map<
    string,
    {
      artist: string;
      artworkUrl: string;
      songCount: number;
      genre: string | null;
      score: number;
    }
  >();
  for (const s of catalogPool) {
    if (s.artist.trim().toLowerCase() === lower) continue;
    const key = s.artist.trim().toLowerCase();
    const sameGenre =
      s.genre && genreSet.has(s.genre.trim().toLowerCase()) ? 3 : 0;
    const existing = otherArtistsMap.get(key);
    if (existing) {
      existing.songCount += 1;
      existing.score += 1 + sameGenre;
    } else {
      otherArtistsMap.set(key, {
        artist: s.artist,
        artworkUrl: s.artworkUrl,
        songCount: 1,
        genre: s.genre ?? null,
        score: 1 + sameGenre,
      });
    }
  }
  const relatedArtists = [...otherArtistsMap.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ artist, artworkUrl, songCount, genre }) => ({
      artist,
      artworkUrl,
      songCount,
      genre,
    }));

  return {
    artist: canonicalName,
    heroArtworkUrl: topSongs[0]?.artworkUrl ?? null,
    totalSongs: artistSongs.length,
    totalPlays,
    genres,
    topSongs,
    albums,
    relatedArtists,
  };
}

/** Smart Autoplay / Track Radio: picks similar & popular catalog tracks. */
export async function getSmartRadioTracks(
  db: Db,
  seed: {
    artist?: string | null;
    genre?: string | null;
    excludeTrackIds?: string[];
    limit?: number;
  }
): Promise<MusicTrack[]> {
  const pool = await searchSongs(db, "", 200);
  const excluded = new Set(seed.excludeTrackIds ?? []);
  const seedArtist = seed.artist?.trim().toLowerCase() || "";
  const seedGenre = seed.genre?.trim().toLowerCase() || "";
  const limit = Math.min(30, Math.max(1, seed.limit ?? 15));

  const scored = pool
    .filter((s) => !excluded.has(s.id))
    .map((song) => {
      let score = Math.min(5, Math.log10((song.plays ?? 0) + 1) * 2);
      if (seedGenre && song.genre?.trim().toLowerCase() === seedGenre) score += 6;
      if (seedArtist && song.artist.trim().toLowerCase() === seedArtist) score += 4;
      score += (song.id.charCodeAt(0) % 7) * 0.15;
      return { song, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map((s) => songToTrack(s.song));
}
