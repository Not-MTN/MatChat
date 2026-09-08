import { logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, unauthorized, readQuery } from "@/lib/api";
import { FAMOUS_GIFS, type GifItem } from "@/lib/sticker-packs";

/**
 * GET /api/gifs?q=…&limit=… — trending (no `q`) or search results for the
 * GIF tab of the picker.
 *
 * Provider keys are server-side only, so browsers never see them:
 *   • GIPHY_API_KEY  → api.giphy.com (trending + search)
 *   • TENOR_API_KEY  → tenor.googleapis.com v2 (featured + search)
 * With neither set (or when the provider errors / times out) the route serves
 * the curated "famous GIFs" list — filtered by title for searches — so the tab
 * always works, just without live trending.
 *
 * Responses are normalized to GifItem so the client doesn't care which
 * provider answered. Cached for a few minutes: trending doesn't change per
 * second and it keeps us well inside free-tier quotas.
 */

export const dynamic = "force-dynamic";

const querySchema = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const PROVIDER_TIMEOUT_MS = 4000;
const CACHE_TTL_MS = 5 * 60 * 1000;

type CacheEntry = { at: number; items: GifItem[]; provider: string };
const cache = new Map<string, CacheEntry>();

function fromCache(key: string): CacheEntry | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit;
}

function remember(key: string, items: GifItem[], provider: string) {
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), items, provider });
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`provider responded ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const num = (v: unknown, fallback: number) => {
  const n = typeof v === "string" ? parseInt(v, 10) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

async function fromGiphy(key: string, q: string | undefined, limit: number): Promise<GifItem[]> {
  const params = new URLSearchParams({ api_key: key, limit: String(limit), rating: "pg-13", bundle: "messaging_non_clips" });
  let url: string;
  if (q) {
    params.set("q", q);
    params.set("lang", "en");
    url = `https://api.giphy.com/v1/gifs/search?${params}`;
  } else {
    url = `https://api.giphy.com/v1/gifs/trending?${params}`;
  }
  const json = (await fetchJson(url)) as {
    data?: Array<{
      id: string;
      title?: string;
      images?: Record<string, { url?: string; width?: string; height?: string }>;
    }>;
  };
  return (json.data ?? []).flatMap((g) => {
    const full = g.images?.downsized_medium?.url ? g.images.downsized_medium : g.images?.original;
    const preview = g.images?.fixed_width_small ?? g.images?.fixed_width ?? full;
    if (!full?.url) return [];
    return [{
      id: `giphy:${g.id}`,
      title: g.title || "GIF",
      previewUrl: preview?.url ?? full.url,
      url: full.url,
      width: num(full.width, 480),
      height: num(full.height, 270),
      provider: "giphy" as const,
    }];
  });
}

async function fromTenor(key: string, q: string | undefined, limit: number): Promise<GifItem[]> {
  const params = new URLSearchParams({
    key,
    client_key: "matchat",
    limit: String(limit),
    media_filter: "gif,tinygif",
    contentfilter: "medium",
  });
  let url: string;
  if (q) {
    params.set("q", q);
    url = `https://tenor.googleapis.com/v2/search?${params}`;
  } else {
    url = `https://tenor.googleapis.com/v2/featured?${params}`;
  }
  const json = (await fetchJson(url)) as {
    results?: Array<{
      id: string;
      content_description?: string;
      media_formats?: Record<string, { url?: string; dims?: [number, number] }>;
    }>;
  };
  return (json.results ?? []).flatMap((g) => {
    const full = g.media_formats?.gif;
    const tiny = g.media_formats?.tinygif ?? full;
    if (!full?.url) return [];
    return [{
      id: `tenor:${g.id}`,
      title: g.content_description || "GIF",
      previewUrl: tiny?.url ?? full.url,
      url: full.url,
      width: full.dims?.[0] ?? 480,
      height: full.dims?.[1] ?? 270,
      provider: "tenor" as const,
    }];
  });
}

function fromCurated(q: string | undefined, limit: number): GifItem[] {
  if (!q) return FAMOUS_GIFS.slice(0, limit);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return FAMOUS_GIFS.filter((g) => {
    const hay = g.title.toLowerCase();
    return terms.some((t) => hay.includes(t));
  }).slice(0, limit);
}

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = readQuery(req, querySchema);
  if (!parsed.ok) return parsed.response;
  const q = parsed.data.q || undefined;
  const limit = parsed.data.limit ?? 30;

  const cacheKey = `${q ?? ""}|${limit}`;
  const cached = fromCache(cacheKey);
  if (cached) {
    return NextResponse.json({ items: cached.items, provider: cached.provider, live: cached.provider !== "curated" });
  }

  const giphyKey = process.env.GIPHY_API_KEY;
  const tenorKey = process.env.TENOR_API_KEY;

  let items: GifItem[] = [];
  let provider = "curated";
  try {
    if (giphyKey) {
      items = await fromGiphy(giphyKey, q, limit);
      provider = "giphy";
    } else if (tenorKey) {
      items = await fromTenor(tenorKey, q, limit);
      provider = "tenor";
    }
  } catch (err) {
    logger.warn("gif provider unavailable — serving the curated list", {
          code: "gif_provider_failed",
          reason: err instanceof Error ? err.message : String(err),
        });
    items = [];
    provider = "curated";
  }

  if (items.length === 0) {
    items = fromCurated(q, limit);
    provider = "curated";
  }

  remember(cacheKey, items, provider);
  return NextResponse.json({ items, provider, live: provider !== "curated" });
}
