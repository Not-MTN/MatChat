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
import { PackMakerModal, refreshCustomEmojiPacks, useCustomEmojiPacks } from "./CustomEmoji";
import { toastBad, toastOk } from "@/lib/ui-toast";
import {
  OfflineSignalGraphic,
  PackEmblemIcon,
  PickerCategoryIcon,
  SearchEmptyGraphic,
} from "@/components/ui/AppIcons";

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
      aria-label={`Send ${s.label} sticker`}
      className={`sticker-tile group relative flex aspect-square w-full items-center justify-center rounded-2xl p-2 transition-colors duration-150 hover:scale-105 hover:bg-hover-2/70 active:scale-95 ${
        loaded ? "" : "tile-loading"
      }`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={s.url}
        alt={s.label}
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className={`h-full w-full select-none object-contain drop-shadow-sm transition-opacity ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </button>
  );
});

function StickerGrid({ items, onPick }: { items: Sticker[]; onPick: (s: Sticker) => void }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-1.5">
      {items.map((s) => (
        <StickerTile key={s.id} s={s} onPick={onPick} />
      ))}
    </div>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="sticky -top-1.5 z-[1] mb-1.5 flex items-center justify-between rounded-lg bg-pop/95 px-1.5 py-1 text-[10px] font-bold uppercase tracking-wider text-fog backdrop-blur-sm">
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
  const [packMakerOpen, setPackMakerOpen] = useState(false);
  const customPacks = useCustomEmojiPacks();
  const rafRef = useRef<number | null>(null);

  const dynamicStickerPacks = useMemo(
    () =>
      customPacks
        .filter((p) => p.kind === "sticker" && p.items.some((it) => it.imageUrl))
        .map((p) => ({
          id: p.id,
          name: p.title,
          cover: p.icon || "",
          badge: "COMMUNITY · FREE",
          stickers: p.items
            .filter((it) => it.imageUrl)
            .map((it) => ({
              id: `${p.id}-${it.shortcode}`,
              emoji: it.glyph || "",
              label: it.label,
              url: it.imageUrl!,
              width: 512,
              height: 512,
            })),
        })),
    [customPacks]
  );

  const allStickerPacks = useMemo(
    () => [...dynamicStickerPacks, ...STICKER_PACKS],
    [dynamicStickerPacks]
  );

  const searching = query.trim().length > 0;
  const results = useMemo(() => (searching ? searchStickers(query) : []), [query, searching]);

  const recentStickers = useMemo<Sticker[]>(
    () =>
      recent.flatMap((e) => {
        const m = (e.meta ?? {}) as Partial<Sticker>;
        if (!m.url) return [];
        return [
          {
            id: e.id,
            emoji: m.emoji ?? "",
            label: m.label ?? "sticker",
            url: m.url,
            width: m.width ?? 512,
            height: m.height ?? 512,
          },
        ];
      }),
    [recent]
  );

  const pick = (s: Sticker) => {
    recordRecent("sticker", s.id, {
      url: s.url,
      emoji: s.emoji,
      label: s.label,
      width: s.width,
      height: s.height,
    });
    onPick({ url: s.url, width: s.width, height: s.height, label: s.label });
  };

  const tabs = useMemo(
    () => [
      ...(recentStickers.length
        ? [{ id: "recent", name: "Frequently used", thumbUrl: null as string | null }]
        : []),
      ...allStickerPacks.map((p) => ({
        id: p.id,
        name: p.name,
        thumbUrl: p.stickers[0]?.url ?? null,
      })),
    ],
    [recentStickers.length, allStickerPacks]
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
      <div className="flex min-h-0">
      {/* Pack rail follows the same side-rail layout as emoji categories. */}
      {!searching && (
        <div className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-e border-line/50 bg-inset/25 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ maxHeight: bodyHeight }}>
          <div className="flex flex-col gap-1">
            {tabs.map((t) => {
              const isActive = active === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  title={t.name}
                  aria-label={t.name}
                  onClick={() => scrollTo(t.id)}
                  className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${
                    isActive
                      ? "bg-accent/15 text-accent ring-1 ring-accent/35"
                      : "text-fog hover:bg-hover-2 hover:text-ink"
                  }`}
                >
                  {t.id === "recent" ? (
                    <PickerCategoryIcon id="recent" size={17} />
                  ) : t.thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={t.thumbUrl}
                      alt={t.name}
                      loading="lazy"
                      className="h-6 w-6 object-contain"
                    />
                  ) : (
                    <PackEmblemIcon packId={t.id} size={16} />
                  )}
                  {isActive && (
                    <span className="abs-center-x tab-indicator-anim absolute -bottom-[2px] h-[2.5px] w-4 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setPackMakerOpen(true)}
            aria-label="Open sticker studio"
            className="mc-press min-h-11 w-11 shrink-0 rounded-xl bg-accent/15 text-[10px] font-bold text-accent transition hover:bg-accent/25"
          >
            +
          </button>
        </div>
      )}

      <div
        ref={bodyRef}
        onScroll={handleScroll}
        className="emoji-scroll min-w-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2 [touch-action:pan-y]"
        style={{ maxHeight: bodyHeight, minHeight: 190 }}
      >
        {searching ? (
          results.length === 0 ? (
            <Empty kind="search" text={`No stickers for “${query}”`} />
          ) : (
            <>
              <SectionTitle>
                <PersianText text={"Results"} />
              </SectionTitle>
              <StickerGrid items={results} onPick={pick} />
            </>
          )
        ) : (
          <>
            {recentStickers.length > 0 && (
              <section data-pack="recent" className="mb-3">
                <SectionTitle
                  action={
                    <button
                      type="button"
                      onClick={() => clearRecent("sticker")}
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-fog hover:bg-hover-2 hover:text-ink"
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

            {allStickerPacks.map((p) => (
              <section
                key={p.id}
                data-pack={p.id}
                className="mb-3 last:mb-0"
                style={{ contentVisibility: "auto", containIntrinsicSize: "auto 290px" }}
              >
                {/*
                  No badge chip. The pack header used to carry an accent pill
                  ("ANIMATED", "NITRO FREE") beside every title, which competed
                  with the section name it was labelling and made a list of eight
                  packs look like eight adverts. The pack name is the label.
                */}
                <SectionTitle>
                  {p.name}
                </SectionTitle>
                <StickerGrid items={p.stickers} onPick={pick} />
              </section>
            ))}
          </>
        )}
      </div>

      </div>
      <PackMakerModal open={packMakerOpen} onClose={() => setPackMakerOpen(false)} />
    </>
  );
}

/* ────────────────────────────── GIFs ─────────────────────────────── */

const GIF_REACTION_CHIPS = [
  { id: "", label: "Trending" },
  { id: "laugh", label: "Laugh" },
  { id: "love", label: "Love" },
  { id: "hype", label: "Hype" },
  { id: "dance", label: "Vibing" },
  { id: "mind blown", label: "Shocked" },
  { id: "applause", label: "Clap" },
  { id: "cat", label: "Cats" },
] as const;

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
  onSave,
  saving,
}: {
  g: GifItem;
  onPick: (g: GifItem) => void;
  onBroken: (id: string) => void;
  onSave: (g: GifItem) => void;
  saving: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const ratio = g.width && g.height ? g.width / g.height : 16 / 9;
  return (
    <div className="group relative mb-1.5 break-inside-avoid">
      <button
        type="button"
        onClick={() => onPick(g)}
        title={g.title}
        aria-label={`Send GIF: ${g.title}`}
        className={`gif-tile mc-press relative block w-full overflow-hidden rounded-xl ring-1 ring-white/8 transition hover:ring-accent/60 ${loaded ? "" : "tile-loading"}`}
        style={{ aspectRatio: String(ratio) }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={g.previewUrl} alt={g.title} loading="lazy" decoding="async" draggable={false}
          onLoad={() => setLoaded(true)} onError={() => onBroken(g.id)}
          className={`h-full w-full object-cover transition-colors duration-200 group-hover:scale-103 ${loaded ? "opacity-100" : "opacity-0"}`} />
      </button>
      <button type="button" onClick={() => onSave(g)} disabled={saving}
        aria-label={`Save ${g.title} as emoji`} title="Save as emoji"
        className="absolute bottom-1 end-1 grid h-11 w-11 place-items-center rounded-lg bg-black/75 text-white hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50">
        <span aria-hidden="true">{saving ? "…" : "☆"}</span>
      </button>
    </div>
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
  const [chipTopic, setChipTopic] = useState("");
  const typedQuery = query.trim();
  const effectiveQuery = typedQuery || chipTopic;
  const debounced = useDebounced(effectiveQuery, typedQuery ? 320 : 40);
  const recent = useRecent("gif");
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  const [savingGif, setSavingGif] = useState<string | null>(null);

  const { data, loading: isLoading, error: isError } = useGifs(debounced);

  const recentGifs = useMemo<GifItem[]>(
    () =>
      recent.flatMap((e) => {
        const m = (e.meta ?? {}) as Partial<GifItem>;
        if (!m.url) return [];
        return [
          {
            id: e.id,
            title: m.title ?? "GIF",
            previewUrl: m.previewUrl ?? m.url,
            url: m.url,
            width: m.width ?? 480,
            height: m.height ?? 270,
            provider: m.provider ?? "curated",
          },
        ];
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

  const saveGif = async (g: GifItem) => {
    if (savingGif) return;
    setSavingGif(g.id);
    try {
      const response = await fetch("/api/emojis", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_gif", url: g.url, title: (g.title || "GIF").slice(0, 60) }),
      });
      const result = await response.json() as { error?: string; saved?: boolean };
      if (!response.ok) throw new Error(result.error || "Could not save GIF");
      await refreshCustomEmojiPacks();
      toastOk(result.saved ? localizedUi("Saved as emoji") : localizedUi("Already saved as emoji"));
    } catch (error) {
      toastBad(error instanceof Error ? error.message : localizedUi("Could not save GIF"));
    } finally { setSavingGif(null); }
  };

  const markBroken = (id: string) =>
    setBroken((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });

  return (
    <>
      {/* 1-Tap Quick Reaction Topic Chips */}
      {!typedQuery && (
        <div className="flex gap-1.5 overflow-x-auto border-b border-line/50 bg-inset/25 px-2.5 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {GIF_REACTION_CHIPS.map((chip) => {
            const selected = chipTopic === chip.id;
            return (
              <button
                key={chip.label}
                type="button"
                onClick={() => setChipTopic((prev) => (prev === chip.id && chip.id !== "" ? "" : chip.id))}
                className={`mc-press shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                  selected
                    ? "bg-accent text-white shadow-sm"
                    : "border border-line/60 bg-panel/70 text-mist hover:border-accent/40 hover:text-ink"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      )}

      <div
        className="emoji-scroll overflow-y-auto overscroll-contain px-2.5 py-2 [touch-action:pan-y]"
        style={{ maxHeight: bodyHeight, minHeight: 190 }}
      >
        {showRecent && (
          <section className="mb-3">
            <SectionTitle
              action={
                <button
                  type="button"
                  onClick={() => clearRecent("gif")}
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-fog hover:bg-hover-2 hover:text-ink"
                >
                  Clear
                </button>
              }
            >
              <PersianText text={"Frequently used"} />
            </SectionTitle>
            <div className="columns-2 gap-1.5 sm:columns-3">
              {recentGifs.map((g) => (
                <GifTile key={`r-${g.id}`} g={g} onPick={pick} onBroken={markBroken} onSave={saveGif} saving={savingGif === g.id} />
              ))}
            </div>
          </section>
        )}

        <SectionTitle>
          {debounced ? `Results · ${debounced}` : data?.live ? localizedUi("Trending") : localizedUi("Popular")}
        </SectionTitle>

        {isLoading && !data ? (
          <div className="columns-2 gap-1.5 sm:columns-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div
                key={i}
                className="tile-loading mb-1.5 rounded-xl"
                style={{ aspectRatio: i % 3 === 0 ? "1 / 1" : "16 / 10" }}
              />
            ))}
          </div>
        ) : isError ? (
          <Empty kind="offline" text="Couldn't load GIFs. Check your connection and try again." />
        ) : items.length === 0 ? (
          <Empty kind="search" text={debounced ? `No GIFs for “${debounced}”` : "No GIFs right now"} />
        ) : (
          <div className="columns-2 gap-1.5 sm:columns-3">
            {items.map((g) => (
              <GifTile key={g.id} g={g} onPick={pick} onBroken={markBroken} onSave={saveGif} saving={savingGif === g.id} />
            ))}
          </div>
        )}

        {!debounced && (
          <p className="mt-2 px-1 text-center text-[10px] text-fog">
            {data?.provider === "giphy"
              ? localizedUi("Powered by GIPHY")
              : data?.provider === "tenor"
                ? localizedUi("Powered by Tenor")
                : "Curated Reaction GIFs · connect GIPHY or Tenor API for live search"}
          </p>
        )}
      </div>
    </>
  );
}

function Empty({ kind, text }: { kind: "search" | "offline"; text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-9 text-center text-fog">
      {kind === "offline" ? <OfflineSignalGraphic size={38} /> : <SearchEmptyGraphic size={38} />}
      <p className="text-xs font-medium text-fog">{text}</p>
    </div>
  );
}
