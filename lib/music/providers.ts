/**
 * Music providers — FREE ONLY.
 *
 * One interface, N adapters. The rest of the app imports ONLY normalized
 * MusicTrack shapes. UI must never read a provider's raw field.
 * (provider, trackId) is the ONLY persisted identity everywhere.
 *
 * Adapters:
 *   • matchat  — user files through the existing upload pipeline (always works)
 *   • itunes   — Apple iTunes Search API, FREE, NO KEY
 *   • archive  — Internet Archive, FREE, NO KEY (full-length legal audio)
 *   • jamendo  — OPTIONAL, env-gated (JAMENDO_CLIENT_ID); free tier is
 *                non-commercial only — remove first if MatChat becomes commercial
 *
 * resolvePlayback never accepts a client-supplied URL. The server verifies
 * (provider, trackId) against the adapter (cache-first) and hands the browser
 * a URL the browser fetches itself. No MatChat route streams provider bytes.
 */

import type { MusicProvider, MusicTrack } from "@/lib/player";
import { isSafeMediaUrl } from "@/lib/validation";

export type { MusicProvider, MusicTrack };

export type PlaybackKind = "preview" | "full";

export type PlaybackResolved = {
  url: string;
  kind: PlaybackKind;
  /** ISO timestamp; client may re-resolve after this. */
  expiresAt: string | null;
  attribution?: string;
};

export type SearchResult = {
  items: MusicTrack[];
  provider: MusicProvider | "multi";
  /** True when a live provider answered; false when we served stale/empty. */
  live: boolean;
  providerUnavailable?: boolean;
};

export type MusicAdapter = {
  id: MusicProvider;
  /** Human label for attribution lines. */
  label: string;
  /** False when the adapter needs an env key that is unset (jamendo). */
  available: boolean;
  search(q: string, limit: number, country?: string): Promise<MusicTrack[]>;
  lookup(ids: string[], country?: string): Promise<MusicTrack[]>;
  resolve(trackId: string, country?: string): Promise<PlaybackResolved | null>;
};

export const PROVIDER_TIMEOUT_MS = 4000;

/* ── module cache (mirror gifs: Map + TTL + clear-on-cap) ─────────────────── */

type CacheEntry<T> = { at: number; value: T };
const searchCache = new Map<string, CacheEntry<MusicTrack[]>>();
const lookupCache = new Map<string, CacheEntry<MusicTrack | null>>();

const SEARCH_TTL_MS = 45 * 60 * 1000; // 30–60 min
const LOOKUP_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_CAP = 400;

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string, ttl: number): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > ttl) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T) {
  if (map.size > CACHE_CAP) map.clear();
  map.set(key, { at: Date.now(), value });
}

/** Exported for tests — wipe provider caches between assertions. */
export function clearMusicCaches() {
  searchCache.clear();
  lookupCache.clear();
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      // Fixed host, https — never follow a client-supplied URL.
      cache: "no-store",
      redirect: "follow",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`provider responded ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function sanitize(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  return s.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, max);
}

function safeUrl(s: unknown): string | undefined {
  if (typeof s !== "string" || !s) return undefined;
  const t = s.trim();
  if (!isSafeMediaUrl(t)) return undefined;
  // Absolute http(s) only for third-party CDN art/streams — relative is for matchat files.
  if (t.startsWith("/")) return undefined;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return t;
  } catch {
    return undefined;
  }
}

function resizeItunesArt(url: string | undefined, size: 300 | 600): string | undefined {
  if (!url) return undefined;
  // Apple serves 100x100bb by default; replace the size token.
  return url.replace(/100x100bb/, `${size}x${size}bb`).replace(/60x60bb/, `${size}x${size}bb`);
}

function normalizeTrack(partial: {
  provider: MusicProvider;
  trackId: string | number;
  title?: unknown;
  artist?: unknown;
  album?: unknown;
  artworkUrl?: unknown;
  previewUrl?: unknown;
  durationMs?: unknown;
  sourceUrl?: unknown;
  license?: unknown;
  attribution?: unknown;
}): MusicTrack | null {
  const trackId = String(partial.trackId ?? "").trim();
  if (!trackId || trackId.length > 64) return null;
  const title = sanitize(partial.title, 200) || "Unknown title";
  const artist = sanitize(partial.artist, 200) || "Unknown artist";
  const durationRaw =
    typeof partial.durationMs === "number"
      ? partial.durationMs
      : typeof partial.durationMs === "string"
        ? Number(partial.durationMs)
        : NaN;
  const durationMs =
    Number.isFinite(durationRaw) && durationRaw >= 0 && durationRaw <= 86_400_000
      ? Math.round(durationRaw)
      : undefined;
  return {
    provider: partial.provider,
    trackId,
    title,
    artist,
    album: sanitize(partial.album, 200) || undefined,
    artworkUrl: safeUrl(partial.artworkUrl),
    previewUrl: safeUrl(partial.previewUrl),
    durationMs,
    sourceUrl: safeUrl(partial.sourceUrl),
    license: sanitize(partial.license, 80) || undefined,
    attribution: sanitize(partial.attribution, 120) || undefined,
  };
}

/* ── iTunes ───────────────────────────────────────────────────────────────── */

const itunesAdapter: MusicAdapter = {
  id: "itunes",
  label: "iTunes",
  available: true,

  async search(q, limit, country = "us") {
    const key = `itunes:search:${country}:${q.toLowerCase()}:${limit}`;
    const cached = cacheGet(searchCache, key, SEARCH_TTL_MS);
    if (cached) return cached;

    const params = new URLSearchParams({
      term: q,
      media: "music",
      entity: "song",
      limit: String(Math.min(50, Math.max(1, limit))),
      country,
    });
    const json = (await fetchJson(`https://itunes.apple.com/search?${params}`)) as {
      results?: Array<Record<string, unknown>>;
    };
    const items = (json.results ?? [])
      .map((r) =>
        normalizeTrack({
          provider: "itunes",
          trackId: r.trackId as number,
          title: r.trackName,
          artist: r.artistName,
          album: r.collectionName,
          artworkUrl: resizeItunesArt(typeof r.artworkUrl100 === "string" ? r.artworkUrl100 : undefined, 300),
          previewUrl: r.previewUrl,
          durationMs: r.trackTimeMillis,
          attribution: "Provided courtesy of iTunes",
        })
      )
      .filter((t): t is MusicTrack => !!t);
    cacheSet(searchCache, key, items);
    // Warm lookup cache from search results.
    for (const t of items) {
      cacheSet(lookupCache, `itunes:lookup:${country}:${t.trackId}`, t);
    }
    return items;
  },

  async lookup(ids, country = "us") {
    const out: MusicTrack[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const key = `itunes:lookup:${country}:${id}`;
      const hit = cacheGet(lookupCache, key, LOOKUP_TTL_MS);
      if (hit === undefined) missing.push(id);
      else if (hit) out.push(hit);
    }
    if (missing.length === 0) return out;

    const params = new URLSearchParams({
      id: missing.join(","),
      country,
      entity: "song",
    });
    const json = (await fetchJson(`https://itunes.apple.com/lookup?${params}`)) as {
      results?: Array<Record<string, unknown>>;
    };
    for (const r of json.results ?? []) {
      if (r.wrapperType && r.wrapperType !== "track") continue;
      const t = normalizeTrack({
        provider: "itunes",
        trackId: r.trackId as number,
        title: r.trackName,
        artist: r.artistName,
        album: r.collectionName,
        artworkUrl: resizeItunesArt(typeof r.artworkUrl100 === "string" ? r.artworkUrl100 : undefined, 300),
        previewUrl: r.previewUrl,
        durationMs: r.trackTimeMillis,
        attribution: "Provided courtesy of iTunes",
      });
      if (!t) continue;
      cacheSet(lookupCache, `itunes:lookup:${country}:${t.trackId}`, t);
      out.push(t);
    }
    // Remember misses so we don't hammer 404s.
    for (const id of missing) {
      if (!out.some((t) => t.trackId === id)) {
        cacheSet(lookupCache, `itunes:lookup:${country}:${id}`, null);
      }
    }
    return out;
  },

  async resolve(trackId, country = "us") {
    const found = await this.lookup([trackId], country);
    const t = found[0];
    if (!t?.previewUrl) return null;
    // Previews are promotional, stream-only — never download/rehost.
    return {
      url: t.previewUrl,
      kind: "preview",
      expiresAt: null, // URLs rotate; client re-resolves on 404
      attribution: "Provided courtesy of iTunes",
    };
  },
};

/* ── Internet Archive ─────────────────────────────────────────────────────── */

const archiveAdapter: MusicAdapter = {
  id: "archive",
  label: "Internet Archive",
  available: true,

  async search(q, limit) {
    const key = `archive:search:${q.toLowerCase()}:${limit}`;
    const cached = cacheGet(searchCache, key, SEARCH_TTL_MS);
    if (cached) return cached;

    // Music-friendly collections. Terms are AND'd with collection filters.
    const terms = q
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t.replace(/[^\w\-']/g, ""))
      .filter(Boolean)
      .slice(0, 8)
      .join(" AND ");
    if (!terms) return [];

    const params = new URLSearchParams({
      q: `(collection:(audio_music) OR collection:(opensource_audio) OR mediatype:audio) AND (${terms})`,
      "fl[]": "identifier",
      rows: String(Math.min(50, Math.max(1, limit))),
      page: "1",
      output: "json",
      sort: "-downloads",
    });
    // fl[] needs repeating; URLSearchParams collapses same keys — build manually.
    const fl = ["identifier", "title", "creator", "licenseurl", "downloads"].map((f) => `fl[]=${f}`).join("&");
    const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(params.get("q")!)}&${fl}&rows=${params.get("rows")}&page=1&output=json&sort[]=-downloads`;

    const json = (await fetchJson(url)) as {
      response?: { docs?: Array<Record<string, unknown>> };
    };
    const items = (json.response?.docs ?? [])
      .map((d) => {
        const id = typeof d.identifier === "string" ? d.identifier : "";
        if (!id) return null;
        const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator;
        const license = typeof d.licenseurl === "string" ? d.licenseurl : undefined;
        return normalizeTrack({
          provider: "archive",
          trackId: id.slice(0, 64),
          title: d.title,
          artist: creator || "Internet Archive",
          artworkUrl: `https://archive.org/services/img/${encodeURIComponent(id)}`,
          license: license ? license.replace(/^https?:\/\/creativecommons\.org\/licenses\//, "CC ").slice(0, 80) : undefined,
          attribution: "Internet Archive",
        });
      })
      .filter((t): t is MusicTrack => !!t);

    cacheSet(searchCache, key, items);
    for (const t of items) cacheSet(lookupCache, `archive:lookup:${t.trackId}`, t);
    return items;
  },

  async lookup(ids) {
    const out: MusicTrack[] = [];
    for (const id of ids) {
      const key = `archive:lookup:${id}`;
      const hit = cacheGet(lookupCache, key, LOOKUP_TTL_MS);
      if (hit) {
        out.push(hit);
        continue;
      }
      if (hit === null) continue;
      try {
        const meta = (await fetchJson(`https://archive.org/metadata/${encodeURIComponent(id)}`)) as {
          metadata?: Record<string, unknown>;
          files?: Array<Record<string, unknown>>;
        };
        const m = meta.metadata ?? {};
        const title = m.title ?? id;
        const creator = Array.isArray(m.creator) ? m.creator[0] : m.creator;
        const license = typeof m.licenseurl === "string" ? m.licenseurl : undefined;
        // Prefer an mp3; fall back to ogg/flac streamable formats.
        const files = meta.files ?? [];
        const pick =
          files.find((f) => typeof f.name === "string" && /\.mp3$/i.test(f.name) && f.source !== "metadata") ??
          files.find((f) => typeof f.name === "string" && /\.(ogg|oga|m4a)$/i.test(f.name)) ??
          null;
        let sourceUrl: string | undefined;
        let durationMs: number | undefined;
        if (pick && typeof pick.name === "string") {
          sourceUrl = `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(pick.name)}`;
          const len = typeof pick.length === "string" ? Number(pick.length) : typeof pick.length === "number" ? pick.length : NaN;
          // Archive `length` is seconds as a string sometimes.
          if (Number.isFinite(len) && len > 0) durationMs = len > 1000 ? Math.round(len) : Math.round(len * 1000);
        }
        const t = normalizeTrack({
          provider: "archive",
          trackId: id.slice(0, 64),
          title,
          artist: creator || "Internet Archive",
          artworkUrl: `https://archive.org/services/img/${encodeURIComponent(id)}`,
          sourceUrl,
          durationMs,
          license: license
            ? String(license).replace(/^https?:\/\/creativecommons\.org\/licenses\//, "CC ").slice(0, 80)
            : undefined,
          attribution: "Internet Archive",
        });
        cacheSet(lookupCache, key, t);
        if (t) out.push(t);
      } catch {
        cacheSet(lookupCache, key, null);
      }
    }
    return out;
  },

  async resolve(trackId) {
    const found = await this.lookup([trackId]);
    const t = found[0];
    if (!t?.sourceUrl) return null;
    return {
      url: t.sourceUrl,
      kind: "full",
      expiresAt: null,
      attribution: t.license ? `Internet Archive · ${t.license}` : "Internet Archive",
    };
  },
};

/* ── Jamendo (optional, env-gated) ────────────────────────────────────────── */

function jamendoAdapter(): MusicAdapter {
  const clientId = process.env.JAMENDO_CLIENT_ID?.trim() || "";
  return {
    id: "jamendo",
    label: "Jamendo",
    // Free tier is non-commercial apps only. Unset by default — if MatChat ever
    // becomes commercial, this adapter is the first thing to remove.
    available: !!clientId,

    async search(q, limit) {
      if (!clientId) return [];
      const key = `jamendo:search:${q.toLowerCase()}:${limit}`;
      const cached = cacheGet(searchCache, key, SEARCH_TTL_MS);
      if (cached) return cached;

      const params = new URLSearchParams({
        client_id: clientId,
        format: "json",
        limit: String(Math.min(50, Math.max(1, limit))),
        search: q,
        include: "musicinfo",
      });
      const json = (await fetchJson(`https://api.jamendo.com/v3.0/tracks/?${params}`)) as {
        results?: Array<Record<string, unknown>>;
      };
      const items = (json.results ?? [])
        .map((r) =>
          normalizeTrack({
            provider: "jamendo",
            trackId: r.id as string | number,
            title: r.name,
            artist: r.artist_name,
            album: r.album_name,
            artworkUrl: r.image,
            sourceUrl: r.audio,
            durationMs: typeof r.duration === "number" ? r.duration * 1000 : undefined,
            license: r.license_ccurl
              ? String(r.license_ccurl).replace(/^https?:\/\/creativecommons\.org\/licenses\//, "CC ").slice(0, 80)
              : "CC",
            attribution: "Jamendo",
          })
        )
        .filter((t): t is MusicTrack => !!t);
      cacheSet(searchCache, key, items);
      for (const t of items) cacheSet(lookupCache, `jamendo:lookup:${t.trackId}`, t);
      return items;
    },

    async lookup(ids) {
      if (!clientId) return [];
      const out: MusicTrack[] = [];
      const missing: string[] = [];
      for (const id of ids) {
        const key = `jamendo:lookup:${id}`;
        const hit = cacheGet(lookupCache, key, LOOKUP_TTL_MS);
        if (hit === undefined) missing.push(id);
        else if (hit) out.push(hit);
      }
      if (missing.length === 0 || !clientId) return out;
      const params = new URLSearchParams({
        client_id: clientId,
        format: "json",
        id: missing.join(","),
      });
      try {
        const json = (await fetchJson(`https://api.jamendo.com/v3.0/tracks/?${params}`)) as {
          results?: Array<Record<string, unknown>>;
        };
        for (const r of json.results ?? []) {
          const t = normalizeTrack({
            provider: "jamendo",
            trackId: r.id as string | number,
            title: r.name,
            artist: r.artist_name,
            album: r.album_name,
            artworkUrl: r.image,
            sourceUrl: r.audio,
            durationMs: typeof r.duration === "number" ? r.duration * 1000 : undefined,
            license: "CC",
            attribution: "Jamendo",
          });
          if (!t) continue;
          cacheSet(lookupCache, `jamendo:lookup:${t.trackId}`, t);
          out.push(t);
        }
      } catch {
        /* leave misses uncached so a blip can recover */
      }
      return out;
    },

    async resolve(trackId) {
      if (!clientId) return null;
      const found = await this.lookup([trackId]);
      const t = found[0];
      if (!t?.sourceUrl) return null;
      return {
        url: t.sourceUrl,
        kind: "full",
        expiresAt: null,
        attribution: t.license ? `Jamendo · ${t.license}` : "Jamendo",
      };
    },
  };
}

/* ── matchat (user files — always available, no network) ──────────────────── */

const matchatAdapter: MusicAdapter = {
  id: "matchat",
  label: "MatChat",
  available: true,
  async search() {
    return [];
  },
  async lookup() {
    return [];
  },
  async resolve() {
    // User-file playback is resolved from the attachment URL the client already
    // holds (same-origin /api/files/…). There is nothing to look up server-side.
    return null;
  },
};

/* ── registry ─────────────────────────────────────────────────────────────── */

export function getAdapters(): MusicAdapter[] {
  return [itunesAdapter, archiveAdapter, jamendoAdapter(), matchatAdapter];
}

export function getAdapter(id: string): MusicAdapter | null {
  return getAdapters().find((a) => a.id === id) ?? null;
}

export function availableProviders(): MusicProvider[] {
  return getAdapters().filter((a) => a.available && a.id !== "matchat").map((a) => a.id);
}

/** Snapshot shape stored in music_saved_tracks / music_play_history / message metadata. */
export type MusicSnapshot = {
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  previewUrl?: string;
  durationMs?: number;
  sourceUrl?: string;
  license?: string;
  attribution?: string;
};

export function trackToSnapshot(t: MusicTrack): MusicSnapshot {
  // Cap + strip control chars at the boundary so a forged or oversized client
  // payload cannot land in the DB even if a caller skipped normalizeTrack.
  const title = sanitize(t.title, 200) || "Unknown title";
  const artist = sanitize(t.artist, 200) || "Unknown artist";
  const album = sanitize(t.album, 200) || undefined;
  const license = sanitize(t.license, 80) || undefined;
  const attribution = sanitize(t.attribution, 120) || undefined;
  return {
    title,
    artist,
    ...(album ? { album } : {}),
    ...(safeUrl(t.artworkUrl) ? { artworkUrl: safeUrl(t.artworkUrl) } : {}),
    ...(safeUrl(t.previewUrl) ? { previewUrl: safeUrl(t.previewUrl) } : {}),
    ...(t.durationMs != null && Number.isFinite(t.durationMs)
      ? { durationMs: Math.max(0, Math.min(86_400_000, Math.round(t.durationMs))) }
      : {}),
    // sourceUrl for archive/jamendo is fine to snapshot (stable IA paths); iTunes
    // preview URLs rotate — we still keep them as a hint and re-resolve on play.
    ...(safeUrl(t.sourceUrl) ? { sourceUrl: safeUrl(t.sourceUrl) } : {}),
    ...(license ? { license } : {}),
    ...(attribution ? { attribution } : {}),
  };
}

export function snapshotToTrack(
  provider: MusicProvider,
  trackId: string,
  snap: MusicSnapshot
): MusicTrack {
  return {
    provider,
    trackId,
    title: sanitize(snap.title, 200) || "Unknown title",
    artist: sanitize(snap.artist, 200) || "Unknown artist",
    album: sanitize(snap.album, 200) || undefined,
    artworkUrl: safeUrl(snap.artworkUrl),
    previewUrl: safeUrl(snap.previewUrl),
    durationMs: typeof snap.durationMs === "number" ? snap.durationMs : undefined,
    sourceUrl: safeUrl(snap.sourceUrl),
    license: sanitize(snap.license, 80) || undefined,
    attribution: sanitize(snap.attribution, 120) || undefined,
  };
}

/**
 * Search one provider (or all available when provider is omitted/"all").
 * Cache-first; on timeout/5xx returns stale-or-empty with providerUnavailable.
 */
export async function searchMusic(
  q: string,
  opts: { provider?: string; limit?: number; country?: string } = {}
): Promise<SearchResult> {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 25));
  const country = (opts.country || "us").toLowerCase().slice(0, 2);
  const want = opts.provider && opts.provider !== "all" ? opts.provider : null;

  if (want) {
    const adapter = getAdapter(want);
    if (!adapter || !adapter.available || adapter.id === "matchat") {
      return { items: [], provider: (want as MusicProvider) || "itunes", live: false, providerUnavailable: true };
    }
    try {
      const items = await adapter.search(q, limit, country);
      return { items, provider: adapter.id, live: true };
    } catch {
      const staleKey = `${adapter.id}:search:${country}:${q.toLowerCase()}:${limit}`;
      // archive keys omit country
      const stale =
        cacheGet(searchCache, staleKey, SEARCH_TTL_MS * 4) ??
        cacheGet(searchCache, `${adapter.id}:search:${q.toLowerCase()}:${limit}`, SEARCH_TTL_MS * 4) ??
        [];
      return {
        items: stale,
        provider: adapter.id,
        live: false,
        providerUnavailable: true,
      };
    }
  }

  // Multi-provider: fan out to every available FULL-TRACK adapter. iTunes is
  // deliberately excluded here — it only serves 30-second previews, and
  // MatChat's default experience is full songs, not clips. iTunes remains
  // reachable via the explicit provider=itunes path (the "30s previews" chip).
  const adapters = getAdapters().filter(
    (a) => a.available && a.id !== "matchat" && a.id !== "itunes"
  );
  const per = Math.max(5, Math.ceil(limit / Math.max(1, adapters.length)));
  const settled = await Promise.all(
    adapters.map(async (a) => {
      try {
        return { id: a.id, items: await a.search(q, per, country), ok: true as const };
      } catch {
        return { id: a.id, items: [] as MusicTrack[], ok: false as const };
      }
    })
  );
  const items: MusicTrack[] = [];
  let anyLive = false;
  let anyFail = false;
  for (const s of settled) {
    if (s.ok) anyLive = true;
    else anyFail = true;
    for (const t of s.items) {
      if (items.length >= limit) break;
      items.push(t);
    }
  }
  return {
    items,
    provider: "multi",
    live: anyLive,
    providerUnavailable: anyFail && !anyLive,
  };
}

export async function lookupMusic(
  provider: string,
  ids: string[],
  country = "us"
): Promise<MusicTrack[]> {
  const adapter = getAdapter(provider);
  if (!adapter || !adapter.available) return [];
  const capped = ids.map((i) => i.trim()).filter((i) => i.length > 0 && i.length <= 64).slice(0, 20);
  if (capped.length === 0) return [];
  try {
    return await adapter.lookup(capped, country);
  } catch {
    return capped
      .map((id) => cacheGet(lookupCache, `${adapter.id}:lookup:${country}:${id}`, LOOKUP_TTL_MS * 2) ?? cacheGet(lookupCache, `${adapter.id}:lookup:${id}`, LOOKUP_TTL_MS * 2))
      .filter((t): t is MusicTrack => !!t);
  }
}

export async function resolvePlayback(
  provider: string,
  trackId: string,
  country = "us"
): Promise<PlaybackResolved | null> {
  const adapter = getAdapter(provider);
  if (!adapter || !adapter.available || adapter.id === "matchat") return null;
  const id = trackId.trim().slice(0, 64);
  if (!id) return null;
  try {
    return await adapter.resolve(id, country);
  } catch {
    return null;
  }
}

/**
 * Re-resolve a track for message send anti-forgery: overwrite client-supplied
 * title/artist/art with authoritative provider values. Returns null on failure
 * (caller must reject the send).
 */
export async function authoritativeTrack(
  provider: string,
  trackId: string,
  country = "us"
): Promise<MusicTrack | null> {
  if (provider === "matchat") return null;
  const found = await lookupMusic(provider, [trackId], country);
  return found[0] ?? null;
}
