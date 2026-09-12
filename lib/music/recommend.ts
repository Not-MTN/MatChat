/**
 * "Made for you" — a lightweight, honest recommender.
 *
 * There is no ML here and no provider-supplied recommendation endpoint: the
 * free catalogs (iTunes/Archive/Jamendo) are search-only. So the recommender is
 * explainable by construction:
 *
 *   1. Seeds come from the caller's own data — the artists they played
 *      (history) and saved (liked songs), ranked by frequency then recency.
 *   2. Each seed artist is searched against the free catalogs; tracks the user
 *      already has (liked or played) are removed, results are de-duped and
 *      interleaved so no single artist dominates.
 *   3. Cold start (no history, nothing liked) falls back to a small curated
 *      seed list, labelled "Fresh picks".
 *
 * Every item carries its reason string so the UI can show WHY it is there —
 * a recommendation you can't explain is an ad.
 */
import { listPlayHistory, listSavedTracks } from "@/lib/music/queries";
import { searchMusic } from "@/lib/music/providers";
import type { Db } from "@/lib/db";
import type { MusicTrack } from "@/lib/player";

export type Recommendation = {
  track: MusicTrack;
  /** Human explanation, shown on the card. */
  reason: string;
};

export type RecommendationResult = {
  items: Recommendation[];
  /** True when at least one provider answered live. */
  live: boolean;
  providerUnavailable?: boolean;
  /** "history" = personalised from your plays/likes, "fresh" = curated seeds. */
  mode: "history" | "fresh";
};

const KEY = (t: MusicTrack) => `${t.provider}:${t.trackId}`;

/** Curated cold-start seeds — broad, well-stocked search terms. */
const FRESH_SEEDS = [
  "lofi beats",
  "acoustic covers",
  "jazz classics",
  "piano essentials",
  "ambient relax",
  "soul funk",
];

/** Artist names that are too generic to seed a useful search. */
const STOP_ARTISTS = new Set(["unknown artist", "various artists", "shared file", "matchat demo"]);

function cleanArtist(raw: string): string {
  const a = raw.trim();
  if (!a || a.length < 2 || a.length > 60) return "";
  if (STOP_ARTISTS.has(a.toLowerCase())) return "";
  return a;
}

type Seed = { artist: string; weight: number; verb: "liked" | "played" };

/** Rank artists from history+saved: frequency first, recency as tiebreak. */
function seedsFrom(
  history: Awaited<ReturnType<typeof listPlayHistory>>,
  saved: Awaited<ReturnType<typeof listSavedTracks>>
): Seed[] {
  const score = new Map<string, { weight: number; verb: "liked" | "played"; last: number }>();
  const bump = (artist: string, verb: "liked" | "played", recency: number) => {
    const a = cleanArtist(artist);
    if (!a) return;
    const prev = score.get(a.toLowerCase());
    const weight = (prev?.weight ?? 0) + (verb === "liked" ? 3 : 2);
    const last = Math.max(prev?.last ?? 0, recency);
    // "liked" outranks "played" when both exist.
    score.set(a.toLowerCase(), { weight, verb: prev?.verb === "liked" || verb === "liked" ? "liked" : "played", last });
  };

  saved.forEach((r, i) => bump(r.track.artist, "liked", saved.length - i));
  history.forEach((r, i) => bump(r.track.artist, "played", history.length + 10 - i));

  return [...score.entries()]
    .sort((a, b) => b[1].weight - a[1].weight || b[1].last - a[1].last)
    .slice(0, 4)
    .map(([artist, v]) => ({ artist: artist[0]!.toUpperCase() + artist.slice(1), weight: v.weight, verb: v.verb }));
}

function titleKey(t: MusicTrack): string {
  return `${t.title.toLowerCase()}|${t.artist.toLowerCase()}`;
}

/**
 * Build the recommendation shelf. Provider failures degrade to
 * { items: [], live: false, providerUnavailable: true } — the UI shows the
 * honest offline state instead of pretending to recommend.
 */
export async function recommendFor(
  db: Db,
  userId: string,
  opts: { limit?: number } = {}
): Promise<RecommendationResult> {
  const limit = Math.min(30, Math.max(6, opts.limit ?? 18));

  const [history, saved] = await Promise.all([
    listPlayHistory(db, userId, 50),
    listSavedTracks(db, userId, 100),
  ]);

  const known = new Set<string>();
  for (const r of history) known.add(KEY(r.track));
  for (const r of saved) known.add(KEY(r.track));
  const knownTitles = new Set([...history, ...saved].map((r) => titleKey(r.track)));

  const seeds = seedsFrom(history, saved);
  const personalised = seeds.length > 0;

  const queries: { q: string; reason: string }[] = personalised
    ? seeds.map((s) => ({
        q: s.artist,
        reason: s.verb === "liked" ? `Because you liked ${s.artist}` : `Because you played ${s.artist}`,
      }))
    : FRESH_SEEDS.slice(0, 4).map((q) => ({ q, reason: "Fresh picks for you" }));

  // Fan out; searchMusic already degrades per-adapter and never throws.
  const per = Math.max(6, Math.ceil(limit / Math.max(1, queries.length)) + 4);
  const settled = await Promise.all(
    queries.map(async (seed) => {
      try {
        const res = await searchMusic(seed.q, { provider: "all", limit: per });
        return { ...seed, res };
      } catch {
        return { ...seed, res: { items: [] as MusicTrack[], provider: "multi" as const, live: false, providerUnavailable: true } };
      }
    })
  );

  const buckets: Recommendation[][] = [];
  let live = false;
  let anyFail = false;
  for (const s of settled) {
    if (s.res.live) live = true;
    else anyFail = true;
    const bucket: Recommendation[] = [];
    const seenInBucket = new Set<string>();
    for (const track of s.res.items) {
      if (bucket.length >= Math.ceil(limit / Math.max(1, queries.length))) break;
      if (known.has(KEY(track))) continue; // already played / liked
      const tk = titleKey(track);
      if (knownTitles.has(tk) || seenInBucket.has(tk)) continue; // same song, another provider
      seenInBucket.add(tk);
      known.add(KEY(track));
      knownTitles.add(tk);
      bucket.push({ track, reason: s.reason });
    }
    if (bucket.length) buckets.push(bucket);
  }

  // Round-robin interleave so shelves feel varied, then cap.
  const items: Recommendation[] = [];
  for (let i = 0; ; i++) {
    let pushed = false;
    for (const b of buckets) {
      if (b[i]) {
        items.push(b[i]!);
        pushed = true;
      }
      if (items.length >= limit) break;
    }
    if (!pushed || items.length >= limit) break;
  }

  return {
    items,
    live,
    ...(items.length === 0 && anyFail ? { providerUnavailable: true } : {}),
    mode: personalised ? "history" : "fresh",
  };
}
