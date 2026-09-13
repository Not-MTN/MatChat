/**
 * AI for the music catalog — playlist generation and song suggestions.
 *
 * Two engines behind one interface:
 *
 *   • "ai"    — an OpenAI-compatible chat completions endpoint, configured with
 *               OPENAI_API_KEY (+ optional OPENAI_BASE_URL / OPENAI_MODEL). The
 *               model only ever *picks ids* from the real catalog — it cannot
 *               invent songs that do not exist, because its answer is
 *               intersected with the table and anything unknown is dropped.
 *   • "smart" — a deterministic local engine (token overlap on
 *               genre/artist/album/title + popularity + the user's own likes).
 *               Zero network, zero key, and the same response shape.
 *
 * The UI labels which engine ran. An answer that pretends to be AI but is a
 * coincidence of keyword matching would be exactly the kind of dishonesty this
 * app refuses elsewhere.
 */
import { desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { musicSongs } from "@/db/schema";
import { listPlayHistory, listSavedTracks } from "@/lib/music/queries";
import { cleanText } from "@/lib/music/ai-text";
import type { CatalogSong } from "@/lib/music/catalog";
import { rowToSong } from "@/lib/music/catalog";
import { z } from "zod";

export type AiMode = "ai" | "smart";

export type PlaylistPlan = {
  title: string;
  description: string;
  songIds: string[];
  mode: AiMode;
};

/** Slim song shape used while scoring — full rows are hydrated at the end. */
export type Suggestion = {
  song: Pick<CatalogSong, "id" | "title" | "artist" | "album" | "genre" | "year" | "plays">;
  reason: string;
  mode: AiMode;
};

const AI_TIMEOUT_MS = 15_000;

/*
 * How much of the library either engine gets to look at, in three tiers.
 *
 * This used to be a single number: `ORDER BY plays DESC LIMIT 400`. That made
 * song #401 permanently invisible to BOTH engines — not unlikely to be picked,
 * structurally impossible. A library of ten thousand songs would recommend from
 * the same four hundred forever, quietly, with nothing anywhere to say so.
 *
 * Raising the number is not the fix. Every candidate is printed into the prompt
 * sent to the model, so the cap is a cost and context-window limit rather than
 * a laziness limit — 400 lines is already several thousand tokens per request.
 * The fix is to RECALL rather than truncate: the filter moves into SQL, which
 * can search all of the library cheaply, and only the survivors are handed to
 * an engine. The tiers sum to CATALOG_MAX so the prompt budget is unchanged.
 */
const RECALL_RELEVANT = 200;
const RECALL_POPULAR = 120;
const RECALL_DISCOVERY = 80;
const CATALOG_MAX = 400;

export function aiConfig(): { configured: boolean; baseUrl: string; model: string } {
  const configured = !!process.env.OPENAI_API_KEY?.trim();
  return {
    configured,
    baseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
    model: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
  };
}

/** Minimal OpenAI-compatible chat call. Throws on anything not 200. */
async function chatJson(system: string, user: string): Promise<string> {
  const { configured, baseUrl, model } = aiConfig();
  if (!configured) throw new Error("AI is not configured");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.7,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`AI responded ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error("AI returned no content");
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/** Pull the first JSON object out of a model reply (models love to add prose). */
function extractJson(raw: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  const candidate = fenced ? fenced[1]! : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) throw new Error("No JSON in AI reply");
  return JSON.parse(candidate.slice(start, end + 1));
}

const playlistReplySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).optional().default(""),
  ids: z.array(z.string().trim().min(1).max(64)).min(1).max(40),
});

type Candidate = Suggestion["song"];

/** What a particular request already knows about the listener or the prompt. */
export type RecallHints = {
  /** Prompt words, matched against title / artist / album / genre. */
  words?: string[];
  /** Artists this user already plays or likes. */
  artists?: string[];
  /** Genres this user already plays or likes. */
  genres?: string[];
};

const CANDIDATE_COLS = {
  id: musicSongs.id,
  title: musicSongs.title,
  artist: musicSongs.artist,
  album: musicSongs.album,
  genre: musicSongs.genre,
  year: musicSongs.year,
  plays: musicSongs.plays,
};

/**
 * `%` and `_` are ILIKE wildcards, and these patterns are built from text a
 * person typed. `tokens()` already strips anything that is not a letter or a
 * digit, so in practice none survive — but a pattern that quietly matches the
 * whole table is a slow query and a wrong answer, and this runs on user input.
 */
function likePattern(word: string): string {
  return `%${word.replace(/[%_\\]/g, "")}%`;
}

function relevanceFilter(hints: RecallHints) {
  const clauses = [];
  for (const word of hints.words ?? []) {
    const pat = likePattern(word);
    clauses.push(
      ilike(musicSongs.title, pat),
      ilike(musicSongs.artist, pat),
      ilike(musicSongs.album, pat),
      ilike(musicSongs.genre, pat)
    );
  }
  for (const artist of hints.artists ?? []) {
    if (artist) clauses.push(ilike(musicSongs.artist, artist.slice(0, 200)));
  }
  for (const genre of hints.genres ?? []) {
    if (genre) clauses.push(ilike(musicSongs.genre, genre.slice(0, 200)));
  }
  return clauses.length ? or(...clauses) : undefined;
}

/**
 * Choose the candidates worth considering, out of the WHOLE library.
 *
 * Three recalls, kept separate because "which songs are relevant" and "how many
 * can be considered at all" are different questions:
 *
 *   1. relevance — matches the prompt or the listener's own taste, by
 *      popularity. This is the tier that makes a search-style request able to
 *      find a song nobody has played yet.
 *   2. popular — the most-played overall, so a prompt that matches nothing
 *      still gets a sensible deterministic answer rather than a random one.
 *   3. discovery — a RANDOM sample of everything else. This is the tier that
 *      makes song #401 reachable at all. Without it the long tail is excluded
 *      by construction, no matter how the other two tiers are tuned.
 *
 * Tiers 2 and 3 overlap by design, so results are deduped by identity in tier
 * order: relevance first, then popular, then discovery.
 */
export async function catalogSlice(db: Db, hints: RecallHints = {}): Promise<Candidate[]> {
  const relevant = relevanceFilter(hints);

  const tiers: Candidate[][] = [];
  if (relevant) {
    tiers.push(
      (await db
        .select(CANDIDATE_COLS)
        .from(musicSongs)
        .where(relevant)
        .orderBy(desc(musicSongs.plays), desc(musicSongs.createdAt))
        .limit(RECALL_RELEVANT)) as Candidate[]
    );
  }
  tiers.push(
    (await db
      .select(CANDIDATE_COLS)
      .from(musicSongs)
      .orderBy(desc(musicSongs.plays), desc(musicSongs.createdAt))
      .limit(RECALL_POPULAR)) as Candidate[]
  );
  tiers.push(
    (await db
      .select(CANDIDATE_COLS)
      .from(musicSongs)
      .orderBy(sql`random()`)
      .limit(RECALL_DISCOVERY)) as Candidate[]
  );

  const byId = new Map<string, Candidate>();
  for (const tier of tiers) {
    for (const c of tier) if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()].slice(0, CATALOG_MAX);
}

/* ── smart (offline) engine ───────────────────────────────────────────────── */

const STOPWORDS = new Set([
  "a", "an", "and", "the", "of", "for", "with", "to", "in", "on", "some", "me",
  "my", "playlist", "mix", "songs", "song", "music", "please", "that", "feel",
  "vibes", "vibe", "make", "create", "give", "want", "like", "best", "good",
]);

function tokens(s: string): string[] {
  return cleanText(s, 200)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/**
 * Deterministic playlist from a prompt: token overlap on genre/artist/album/
 * title, popularity as the tiebreak. Pure and testable.
 */
export function smartPlaylistPlan(
  prompt: string,
  catalog: Candidate[],
  likedArtists: string[] = [],
  max = 20
): PlaylistPlan {
  const want = tokens(prompt);
  const liked = new Set(likedArtists.map((a) => a.toLowerCase()));
  const scored = catalog
    .map((song) => {
      const hay = tokens(`${song.title} ${song.artist} ${song.album} ${song.genre ?? ""}`);
      const overlap = want.filter((w) => hay.some((h) => h === w || h.startsWith(w) || w.startsWith(h))).length;
      const likedBoost = liked.has(song.artist.toLowerCase()) ? 3 : 0;
      const popularity = Math.min(5, Math.floor((song.plays ?? 0) / 10));
      return { song, score: overlap * 4 + likedBoost + popularity };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.song.plays - a.song.plays)
    .slice(0, max);

  const picked = scored.length >= 3
    ? scored
    : // Prompt matched almost nothing: fall back to the most-played strip.
      catalog
        .slice()
        .sort((a, b) => b.plays - a.plays)
        .slice(0, max)
        .map((song) => ({ song, score: 0 }));

  const topGenre = want[0];
  const title = topGenre
    ? `${titleCase(topGenre)} mix`
    : prompt.trim().slice(0, 40) || "Smart mix";
  return {
    title: `${title} · smart`,
    description: prompt.trim()
      ? `Picked from your catalog for “${cleanText(prompt, 120)}” — matched by genre, artist and mood.`
      : "The most-played songs in your catalog right now.",
    songIds: picked.map((p) => p.song.id),
    mode: "smart",
  };
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ── public API ───────────────────────────────────────────────────────────── */

/**
 * Build a playlist plan for `prompt`. Uses the AI endpoint when configured;
 * always degrades to the smart engine rather than failing — a playlist request
 * should never 500 because someone else's API had a bad day.
 */
export async function planPlaylist(
  db: Db,
  userId: string,
  prompt: string
): Promise<PlaylistPlan> {
  const liked = await listSavedTracks(db, userId, 100);
  const likedArtists = [...new Set(liked.map((r) => r.track.artist))];

  // Recall against the whole library: the prompt's own words plus the artists
  // this person already likes. See catalogSlice for why this is a filter and
  // not a LIMIT — a bare LIMIT hid everything past the most-played 400.
  const catalog = await catalogSlice(db, { words: tokens(prompt), artists: likedArtists });
  if (catalog.length === 0) {
    return { title: "Empty catalog", description: "Upload some songs first.", songIds: [], mode: "smart" };
  }

  const { configured } = aiConfig();
  if (configured) {
    try {
      const listing = catalog
        .map((s) => `${s.id} | ${s.title} — ${s.artist} [${s.album}${s.genre ? ` · ${s.genre}` : ""}] plays:${s.plays}`)
        .join("\n");
      const raw = await chatJson(
        [
          "You are the music curator of a chat app. The user describes a mood or an occasion,",
          "you pick songs from THEIR catalog (and only from it) that fit.",
          "Reply with STRICT JSON only: {\"title\": string, \"description\": string, \"ids\": [string, …]}",
          "where ids are catalog ids from the list. Pick 10-20 songs unless the catalog is smaller.",
          "Title: max 6 words, no quotes. Description: one short sentence.",
        ].join(" "),
        `User's liked artists: ${likedArtists.slice(0, 15).join(", ") || "(none yet)"}\n\nRequest: ${cleanText(prompt, 300)}\n\nCatalog:\n${listing}`
      );
      const parsed = playlistReplySchema.parse(extractJson(raw));
      const wanted = new Set(parsed.ids);
      const valid = catalog.filter((s) => wanted.has(s.id));
      if (valid.length >= 3) {
        return {
          title: cleanText(parsed.title, 80) || "AI mix",
          description: cleanText(parsed.description, 300),
          songIds: valid.map((s) => s.id),
          mode: "ai",
        };
      }
    } catch {
      // fall through to the smart engine — labelled honestly below.
    }
  }

  const plan = smartPlaylistPlan(prompt, catalog, likedArtists);
  return plan;
}

/**
 * Suggestions for the "Made for you" shelf, from the user's own plays + likes.
 * Same two-engine split: AI ranks candidates when configured, otherwise a
 * transparent scoring (same artist > same genre > popularity) runs locally.
 */
export async function suggestSongs(
  db: Db,
  userId: string,
  limit = 12
): Promise<{ items: Suggestion[]; mode: AiMode }> {
  const [history, saved] = await Promise.all([
    listPlayHistory(db, userId, 50),
    listSavedTracks(db, userId, 100),
  ]);
  const known = new Set<string>([
    ...history.map((r) => r.trackId),
    ...saved.map((r) => r.trackId),
  ]);
  const seedArtists = new Set<string>(
    [...saved.map((r) => r.track.artist), ...history.map((r) => r.track.artist)].map((a) => a.toLowerCase())
  );
  const seedGenres = new Set<string>(
    [...saved.map((r) => r.track.attribution ?? ""), ...history.map((r) => r.track.attribution ?? "")]
      .filter(Boolean)
      .map((g) => g.toLowerCase())
  );

  // Recall on taste: the artists and genres this person actually listens to,
  // plus a random slice so unfamiliar corners of the library stay reachable.
  const catalog = await catalogSlice(db, {
    artists: [...seedArtists],
    genres: [...seedGenres],
  });
  // Full rows for the final picks are hydrated by hydrateSuggestions.
  const candidates = catalog.filter((s) => !known.has(s.id));
  if (candidates.length === 0) return { items: [], mode: "smart" };

  const { configured } = aiConfig();
  if (configured) {
    try {
      const seeds = [...seedArtists].slice(0, 10).join(", ") || "(none)";
      const listing = candidates
        .slice(0, 120)
        .map((s) => `${s.id} | ${s.title} — ${s.artist}${s.genre ? ` [${s.genre}]` : ""}`)
        .join("\n");
      const raw = await chatJson(
        "You suggest the next songs a user should hear from THEIR catalog. Reply STRICT JSON: {\"ids\":[…]} — 8 to 12 ids, chosen because they fit the user's listening history. Never repeat what they already played or liked.",
        `User's top artists: ${seeds}\n\nCandidates:\n${listing}`
      );
      const parsed = z.object({ ids: z.array(z.string()).min(1).max(20) }).parse(extractJson(raw));
      const wanted = new Set(parsed.ids);
      const picks = candidates.filter((s) => wanted.has(s.id)).slice(0, limit);
      if (picks.length >= 3) {
        return {
          items: picks.map((s) => ({
            song: s,
            reason: "AI picked for you",
            mode: "ai" as const,
          })),
          mode: "ai",
        };
      }
    } catch {
      // fall through
    }
  }

  const scored = candidates
    .map((s) => {
      const artistHit = seedArtists.has(s.artist.toLowerCase()) ? 5 : 0;
      const genreHit = s.genre && seedGenres.has(s.genre.toLowerCase()) ? 3 : 0;
      const popularity = Math.min(4, Math.floor((s.plays ?? 0) / 10));
      return { s, score: artistHit + genreHit + popularity + Math.random() * 0.5 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const items: Suggestion[] = [];
  for (const { s } of scored) {
    const artistHit = seedArtists.has(s.artist.toLowerCase());
    const reason = artistHit
      ? `Because you like ${s.artist}`
      : s.plays > 0
        ? "Popular in your library"
        : "New in your library";
    items.push({ song: s, reason, mode: "smart" });
  }
  return { items, mode: "smart" };
}

/** Full rows for ids suggested by either engine (order preserved). */
export async function hydrateSuggestions(
  db: Db,
  suggestions: Suggestion[]
): Promise<Array<{ song: CatalogSong; reason: string; mode: AiMode }>> {
  const ids = suggestions.map((s) => s.song.id);
  if (ids.length === 0) return [];
  const rows = await db.select().from(musicSongs).where(inArray(musicSongs.id, ids));
  const byId = new Map(rows.map((r) => [r.id, rowToSong(r)]));
  return suggestions
    .map((s) => {
      const song = byId.get(s.song.id);
      return song ? { song, reason: s.reason, mode: s.mode } : null;
    })
    .filter((x): x is { song: CatalogSong; reason: string; mode: AiMode } => !!x);
}

/** Total catalog plays — a cheap "library activity" number for the admin sheet. */
export async function catalogPlayTotal(db: Db): Promise<number> {
  const [row] = await db.select({ v: sql<number>`coalesce(sum(${musicSongs.plays}), 0)::int` }).from(musicSongs);
  return Number(row?.v ?? 0);
}

export { eq };
