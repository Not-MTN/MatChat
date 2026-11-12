"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  STICKER_PACKS,
  searchStickers,
  type GifItem,
  type Sticker,
} from "@/lib/sticker-packs";
import { clearRecent, recordRecent, useRecent } from "@/lib/recent-picks";

/**
 * The Stickers and GIFs tabs of the composer picker.
 *
 * Stickers: built-in animated packs with a pack strip (like Telegram's sticker
 * bar), a "Frequently used" section at the top and keyword search.
 *
 * GIFs: a masonry grid fed by /api/gifs — trending when the search box is
 * empty, results as you type (debounced). "Frequently used" GIFs come first.
 *
 * Both record picks in localStorage through lib/recent-picks so the recent
 * sections reflect what this person actually sends.
 */

export interface StickerPick {
  url: string;
  width: number;
  height: number;
  label: string;
}

export interface GifPick {
  url: string;
  width: number;
  height: number;
  label: string;
}

/* ──────────────────────────── Stickers ──────────────────────────── */

const StickerTile = React.memo(function StickerTile({
  s,
  onPick,
}: {
  s: Sticker;
  onPick: (s: Sticker) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  return (
    <button
      type="button"
      onClick={() => onPick(s)}
      title={s.label}
      aria-label={`Send ${s.emoji} sticker`}
      className={`sticker-tile relative flex w-full items-center justify-center p-1.5 ${loaded ? "" : "tile-loading"}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={s.url}
        alt={s.emoji}
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className={`h-full w-full select-none object-contain transition-opacity ${loaded ? "opacity-100" : "opacity-0"}`}
      />
    </button>
  );
});

function StickerGrid({ items, onPick }: { items: Sticker[]; onPick: (s: Sticker) => void }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(68px,1fr))] gap-1">
      {items.map((s) => (
        <StickerTile key={s.id} s={s} onPick={onPick} />
      ))}
    </div>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="sticky -top-1.5 z-[1] mb-1 flex items-center justify-between rounded-lg bg-pop/95 px-1 py-1 text-[11px] font-semibold uppercase tracking-wide text-fog backdrop-blur-sm">
      <span>{children}</span>
      {action}
    </div>
  );
}

export function StickerPanel({
  query,
  onPick,
  bodyHeight,
}: {
  query: string;
  onPick: (pick: StickerPick) => void;
  bodyHeight: string;
}) {
  const recent = useRecent("sticker");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string>("recent");
  const rafRef = useRef<number | null>(null);

  const searching = query.trim().length > 0;
  const results = useMemo(() => (searching ? searchStickers(query) : []), [query, searching]);

  const recentStickers = useMemo<Sticker[]>(
    () =>
      recent.flatMap((e) => {
        const m = (e.meta ?? {}) as Partial<Sticker>;
        if (!m.url) return [];
        return [{
          id: e.id,
          emoji: m.emoji ?? "",
          label: m.label ?? "sticker",
          url: m.url,
          width: m.width ?? 512,
          height: m.height ?? 512,
        }];
      }),
    [recent]
  );

  const pick = (s: Sticker) => {
    recordRecent("sticker", s.id, { url: s.url, emoji: s.emoji, label: s.label, width: s.width, height: s.height });
    onPick({ url: s.url, width: s.width, height: s.height, label: s.label });
  };

  const tabs = useMemo(
    () => [
      ...(recentStickers.length ? [{ id: "recent", name: "Frequently used", cover: "🕘" }] : []),
      ...STICKER_PACKS.map((p) => ({ id: p.id, name: p.name, cover: p.cover })),
    ],
    [recentStickers.length]
  );

  const scrollTo = (id: string) => {
    const body = bodyRef.current;
    const el = body?.querySelector<HTMLElement>(`[data-pack="${id}"]`);
    if (!body || !el) return;
    setActive(id);
    const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 4;
    try {
      body.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    } catch {
      body.scrollTop = Math.max(0, top);
    }
  };

  const handleScroll = () => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const body = bodyRef.current;
      if (!body) return;
      let current = tabs[0]?.id ?? "recent";
      const bodyTop = body.getBoundingClientRect().top;
      for (const t of tabs) {
        const el = body.querySelector<HTMLElement>(`[data-pack="${t.id}"]`);
        if (el && el.getBoundingClientRect().top - bodyTop <= 12) current = t.id;
      }
      setActive((prev) => (prev === current ? prev : current));
    });
  };

  return (
    <>
      {!searching && (
        <div className="flex gap-1 overflow-x-auto px-2 pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((t) => {
            const isActive = active === t.id;
            return (
              <button
                key={t.id}
                type="button"
                title={t.name}
                aria-label={t.name}
                onClick={() => scrollTo(t.id)}
                className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[20px] transition-colors ${
                  isActive ? "bg-hover-2" : "hover:bg-hover-2"
                }`}
              >
                <span className="leading-none">{t.cover}</span>
                {isActive && (
                  <span className="abs-center-x tab-indicator-anim absolute -bottom-[3px] h-[3px] w-5 rounded-full bg-accent" />
                )}
              </button>
            );
          })}
        </div>
      )}
      <div
        ref={bodyRef}
        onScroll={handleScroll}
        className="emoji-scroll overflow-y-auto overscroll-contain px-2 py-1.5 [touch-action:pan-y]"
        style={{ maxHeight: bodyHeight, minHeight: 180 }}
      >
        {searching ? (
          results.length === 0 ? (
            <Empty glyph="🔎" text={`No stickers for “${query}”`} />
          ) : (
            <>
              <SectionTitle><PersianText text={"Results"} /></SectionTitle>
              <StickerGrid items={results} onPick={pick} />
            </>
          )
        ) : (
          <>
            {recentStickers.length > 0 && (
              <section data-pack="recent" className="mb-2">
                <SectionTitle
                  action={
                    <button
                      type="button"
                      onClick={() => clearRecent("sticker")}
                      className="rounded px-1 text-[10px] font-medium normal-case tracking-normal text-fog hover:text-ink"
                    >
                      Clear
                    </button>
                  }
                >
                  <PersianText text={"Frequently used"} />
                </SectionTitle>
                <StickerGrid items={recentStickers} onPick={pick} />
              </section>
            )}
            {STICKER_PACKS.map((p) => (
              <section
                key={p.id}
                data-pack={p.id}
                className="mb-2 last:mb-0"
                style={{ contentVisibility: "auto", containIntrinsicSize: "auto 300px" }}
              >
                <SectionTitle>{p.name}</SectionTitle>
                <StickerGrid items={p.stickers} onPick={pick} />
              </section>
            ))}
          </>
        )}
      </div>
    </>
  );
}

/* ────────────────────────────── GIFs ─────────────────────────────── */

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type GifResponse = { items: GifItem[]; live: boolean; provider: string };

async function fetchGifs(q: string, signal: AbortSignal): Promise<GifResponse> {
  const params = new URLSearchParams({ limit: "30" });
  if (q) params.set("q", q);
  const res = await fetch(`/api/gifs?${params}`, { signal });
  if (!res.ok) throw new Error(`GIFs unavailable (${res.status})`);
  return res.json();
}

/** Small in-memory cache so flipping tabs / retyping a query is instant. */
const gifCache = new Map<string, GifResponse>();

function useGifs(q: string) {
  const [state, setState] = useState<{ data: GifResponse | null; loading: boolean; error: boolean }>(() => ({
    data: gifCache.get(q) ?? null,
    loading: !gifCache.has(q),
    error: false,
  }));

  useEffect(() => {
    const cached = gifCache.get(q);
    const controller = new AbortController();
    if (cached) {
      queueMicrotask(() => setState({ data: cached, loading: false, error: false }));
      return () => controller.abort();
    }
    queueMicrotask(() => setState((s) => ({ ...s, loading: true, error: false })));
    fetchGifs(q, controller.signal)
      .then((data) => {
        gifCache.set(q, data);
        if (!controller.signal.aborted) setState({ data, loading: false, error: false });
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setState((s) => ({ data: s.data, loading: false, error: true }));
      });
    return () => controller.abort();
  }, [q]);

  return state;
}

const GifTile = React.memo(function GifTile({
  g,
  onPick,
  onBroken,
}: {
  g: GifItem;
  onPick: (g: GifItem) => void;
  onBroken: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const ratio = g.width && g.height ? g.width / g.height : 16 / 9;
  return (
    <button
      type="button"
      onClick={() => onPick(g)}
      title={g.title}
      aria-label={`Send GIF: ${g.title}`}
      className={`gif-tile mc-press mb-1 block w-full ${loaded ? "" : "tile-loading"}`}
      style={{ aspectRatio: String(ratio) }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={g.previewUrl}
        alt={g.title}
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={() => onBroken(g.id)}
        className={`h-full w-full object-cover transition-opacity ${loaded ? "opacity-100" : "opacity-0"}`}
      />
    </button>
  );
});

export function GifPanel({
  query,
  onPick,
  bodyHeight,
}: {
  query: string;
  onPick: (pick: GifPick) => void;
  bodyHeight: string;
}) {
  const localizedUi = useUiText();
  const debounced = useDebounced(query.trim(), 350);
  const recent = useRecent("gif");
  const [broken, setBroken] = useState<Set<string>>(() => new Set());

  const { data, loading: isLoading, error: isError } = useGifs(debounced);

  const recentGifs = useMemo<GifItem[]>(
    () =>
      recent.flatMap((e) => {
        const m = (e.meta ?? {}) as Partial<GifItem>;
        if (!m.url) return [];
        return [{
          id: e.id,
          title: m.title ?? "GIF",
          previewUrl: m.previewUrl ?? m.url,
          url: m.url,
          width: m.width ?? 480,
          height: m.height ?? 270,
          provider: m.provider ?? "curated",
        }];
      }),
    [recent]
  );

  const items = useMemo(() => (data?.items ?? []).filter((g) => !broken.has(g.id)), [data, broken]);
  const showRecent = !debounced && recentGifs.length > 0;

  const pick = (g: GifItem) => {
    recordRecent("gif", g.id, {
      url: g.url,
      previewUrl: g.previewUrl,
      title: g.title,
      width: g.width,
      height: g.height,
      provider: g.provider,
    });
    onPick({ url: g.url, width: g.width, height: g.height, label: g.title });
  };

  const markBroken = (id: string) =>
    setBroken((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });

  return (
    <div
      className="emoji-scroll overflow-y-auto overscroll-contain px-2 py-1.5 [touch-action:pan-y]"
      style={{ maxHeight: bodyHeight, minHeight: 180 }}
    >
      {showRecent && (
        <section className="mb-2">
          <SectionTitle
            action={
              <button
                type="button"
                onClick={() => clearRecent("gif")}
                className="rounded px-1 text-[10px] font-medium normal-case tracking-normal text-fog hover:text-ink"
              >
                Clear
              </button>
            }
          >
            <PersianText text={"Frequently used"} />
          </SectionTitle>
          <div className="columns-2 gap-1 sm:columns-3">
            {recentGifs.map((g) => (
              <GifTile key={`r-${g.id}`} g={g} onPick={pick} onBroken={markBroken} />
            ))}
          </div>
        </section>
      )}

      <SectionTitle>
        {debounced ? "Results" : data?.live ? localizedUi("Trending") : localizedUi("Popular")}
      </SectionTitle>

      {isLoading && !data ? (
        <div className="columns-2 gap-1 sm:columns-3">
          {Array.from({ length: 9 }).map((_, i) => (
            <div key={i} className="tile-loading mb-1 rounded-[10px]" style={{ aspectRatio: i % 3 === 0 ? "1 / 1" : "16 / 10" }} />
          ))}
        </div>
      ) : isError ? (
        <Empty glyph="📡" text="Couldn't load GIFs. Check your connection and try again." />
      ) : items.length === 0 ? (
        <Empty glyph="🔎" text={debounced ? `No GIFs for “${debounced}”` : "No GIFs right now"} />
      ) : (
        <div className="columns-2 gap-1 sm:columns-3">
          {items.map((g) => (
            <GifTile key={g.id} g={g} onPick={pick} onBroken={markBroken} />
          ))}
        </div>
      )}

      {!debounced && (
        <p className="mt-2 px-1 text-center text-[10px] text-fog">
          {data?.provider === "giphy"
            ? localizedUi("Powered by GIPHY")
            : data?.provider === "tenor"
              ? localizedUi("Powered by Tenor")
              : "Famous GIFs · add GIPHY_API_KEY or TENOR_API_KEY for live trending & search"}
        </p>
      )}
    </div>
  );
}

function Empty({ glyph, text }: { glyph: string; text: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-2 py-8 text-center">
      <span className="text-3xl">{glyph}</span>
      <p className="text-sm text-fog">{text}</p>
    </div>
  );
}
