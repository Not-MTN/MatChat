"use client";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React, {
  startTransition,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { EMOJI_CATEGORIES, searchEmojis } from "@/lib/emoji-data";
import { clearRecent, mergeQuickReactions, recordRecent, useRecent, type RecentKind } from "@/lib/recent-picks";
import { GifPanel, StickerPanel, type GifPick, type StickerPick } from "./StickerGifPanels";
import { CustomEmojiInline, PackMakerModal, useCustomEmojiPacks } from "./CustomEmoji";
import { resolveCustomEmoji } from "@/lib/premium-emojis";
import {
  BoltZapIcon,
  GifTabIcon,
  PackEmblemIcon,
  PickerCategoryIcon,
  SearchEmptyGraphic,
  SparklePrismIcon,
  StickerTabIcon,
} from "@/components/ui/AppIcons";

const RECENT_ID = "recent";

const searchTerms = (query: string) =>
  searchEmojis(query).map((e) => ({ char: e }));

function uniqueEmojis(list: string[]): string[] {
  return Array.from(new Set(list));
}

/**
 * A pick is either a Unicode emoji or a custom one written as `:shortcode:`.
 *
 * The token form is what gets stored — in a message, as a reaction, and in the
 * "frequently used" memory — so anything that draws a pick has to tell the two
 * apart. Returns the bare shortcode, or null for ordinary emoji.
 */
const CUSTOM_TOKEN_RE = /^:([a-zA-Z0-9_]{2,32}):$/;
export function customEmojiShortcode(char: string): string | null {
  return CUSTOM_TOKEN_RE.exec(char)?.[1] ?? null;
}

export type HoveredEmojiInfo = {
  token: string;
  title: string;
  subtitle: string;
  isCustom?: boolean;
};

export const EmojiButton = React.memo(function EmojiButton({
  char,
  label,
  onClick,
  onHover,
  size = "md",
}: {
  char: string;
  label?: string;
  onClick: (char: string) => void;
  onHover?: (char: string) => void;
  size?: "sm" | "md";
}) {
  const dim = size === "sm" ? "h-11 w-11 text-xl" : "h-11 w-11 text-[22px]";
  /*
   * A custom emoji arrives here as its `:shortcode:` token (that is what the
   * recents store), and printing the token put a word in a 44 px cell: it
   * spilled across its neighbours in the Quick and Frequently-used rows. Draw
   * the artwork, exactly as the pack grid does.
   */
  const shortcode = customEmojiShortcode(char);
  return (
    <button
      type="button"
      onClick={() => onClick(char)}
      onMouseEnter={onHover ? () => onHover(char) : undefined}
      title={label || char}
      aria-label={label || char}
      data-custom-emoji={shortcode ? "" : undefined}
      className={`emoji-btn flex shrink-0 select-none items-center justify-center overflow-hidden rounded-xl leading-none transition-transform duration-100 hover:scale-115 hover:bg-hover-2 active:scale-95 ${dim}`}
    >
      {shortcode ? (
        <CustomEmojiInline shortcode={shortcode} size={size === "sm" ? 22 : 25} />
      ) : (
        <span className="leading-none">{char}</span>
      )}
    </button>
  );
});

const EmojiSection = React.memo(function EmojiSection({
  id,
  name,
  emojis,
  onPick,
  onHover,
  onClear,
}: {
  id: string;
  name: string;
  emojis: string[];
  onPick: (char: string) => void;
  onHover?: (char: string, catName: string) => void;
  onClear?: () => void;
}) {
  const handleHover = useCallback(
    (char: string) => {
      onHover?.(char, name);
    },
    [onHover, name]
  );

  return (
    <section
      data-emojicat={id}
      className="mb-2.5 last:mb-0"
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 240px" }}
    >
      <h3 className="sticky -top-1.5 z-[1] mb-1 flex items-center justify-between rounded-lg bg-pop/95 px-1.5 py-1 text-[10px] font-bold uppercase tracking-wider text-fog backdrop-blur-sm">
        <span>{name}</span>
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-fog transition hover:bg-hover-2 hover:text-ink"
          >
            Clear
          </button>
        )}
      </h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))] justify-items-center gap-0.5">
        {emojis.map((e) => (
          <EmojiButton key={e} char={e} onClick={onPick} onHover={handleHover} />
        ))}
      </div>
    </section>
  );
});

export type PickerTab = "emoji" | "stickers" | "gifs";

const TAB_LABELS: Record<PickerTab, string> = {
  emoji: "Emoji",
  stickers: "Stickers",
  gifs: "GIFs",
};

const TAB_PLACEHOLDER: Record<PickerTab, string> = {
  emoji: "Search emoji",
  stickers: "Search stickers",
  gifs: "Search GIPHY & Tenor",
};

export function EmojiPickerPanel({
  onPick,
  onPickSuper,
  quick,
  bodyHeight = "min(48vh, 390px)",
  placeholder,
  recentKind = "emoji",
  onPickSticker,
  onPickGif,
}: {
  onPick: (char: string) => void;
  onPickSuper?: (char: string) => void;
  quick?: string[];
  bodyHeight?: string;
  placeholder?: string;
  recentKind?: Extract<RecentKind, "emoji" | "reaction">;
  onPickSticker?: (pick: StickerPick) => void;
  onPickGif?: (pick: GifPick) => void;
}) {
  const translateStaticLabel = usePersianText();
  const hasTabs = !!onPickSticker || !!onPickGif;
  const [tab, setTab] = useState<PickerTab>("emoji");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string>(EMOJI_CATEGORIES[0].id);
  const [superMode, setSuperMode] = useState(false);
  const [packMakerOpen, setPackMakerOpen] = useState(false);
  const [hovered, setHovered] = useState<HoveredEmojiInfo | null>(null);
  const customPacks = useCustomEmojiPacks();
  const emojiPacks = useMemo(() => customPacks.filter((p) => p.kind === "emoji"), [customPacks]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const storedRecent = useRecent(recentKind);
  /*
   * Recents can outlive the pack they came from: a custom emoji whose pack was
   * removed has no artwork left, only its `:shortcode:`. Those are dropped from
   * the rows rather than shown as text. `customPacks` is a dependency because
   * user packs load after first paint — the entry reappears once its pack does.
   */
  const recent = useMemo(
    () =>
      storedRecent.filter((e) => {
        const code = customEmojiShortcode(e.id);
        return !code || !!resolveCustomEmoji(code);
      }),
    // resolveCustomEmoji reads the pack registry, which `customPacks` mirrors;
    // the linter cannot see that, so the dependency looks unnecessary to it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storedRecent, customPacks]
  );
  const recentChars = useMemo(() => recent.map((e) => e.id), [recent]);
  const quickRow = useMemo(() => (quick ? mergeQuickReactions(recent, quick, quick.length) : null), [quick, recent]);

  const pickEmoji = useCallback(
    (char: string) => {
      if (superMode && onPickSuper) {
        onPickSuper(char);
      } else {
        onPick(char);
      }
      recordRecent(recentKind, char);
    },
    [onPick, onPickSuper, recentKind, superMode]
  );

  /*
   * The picker has one expensive consumer — search over the whole emoji table —
   * and it runs on every keystroke. Deferring the value the SEARCH sees lets the
   * input paint immediately and React drop intermediate queries when it is
   * behind, which on a mid-range phone is the difference between typing and
   * waiting. The input itself still renders `query`, so nothing lags visibly.
   */
  const deferredQuery = useDeferredValue(query);
  const searching = deferredQuery.trim().length > 0;
  const results = useMemo(
    () => (searching ? searchTerms(deferredQuery) : []),
    [deferredQuery, searching]
  );

  const baseSections = useMemo(
    () => EMOJI_CATEGORIES.map((cat) => ({ id: cat.id, name: cat.name, emojis: uniqueEmojis(cat.emojis) })),
    []
  );

  const sections = useMemo(
    () =>
      recentChars.length
        ? [{ id: RECENT_ID, name: "Frequently used", emojis: recentChars }, ...baseSections]
        : baseSections,
    [baseSections, recentChars]
  );
  const firstSectionId = sections[0].id;

  const allSectionIds = useMemo(
    () => [
      ...(recentChars.length ? [RECENT_ID] : []),
      ...emojiPacks.map((p) => `pack-${p.id}`),
      ...baseSections.map((s) => s.id),
    ],
    [recentChars.length, emojiPacks, baseSections]
  );

  const changeQuery = (value: string) => {
    setQuery(value);
    if (!value.trim()) setActive(firstSectionId);
  };

  const clearSearch = () => {
    setQuery("");
    setActive(firstSectionId);
  };

  /**
   * 6.11 — switching to Stickers or GIFs mounts a whole panel (and, for GIFs,
   * starts a search). That work is not urgent: the tap that asked for it should
   * paint first, so the tab highlight appears immediately and the panel arrives
   * in a transition. The same `startTransition` covers the scroll-to-top reset,
   * which is only meaningful once the new panel exists.
   */
  const switchTab = (next: PickerTab) => {
    if (next === tab) return;
    startTransition(() => {
      setTab(next);
      setQuery("");
      setActive(firstSectionId);
    });
  };

  const offsetInBody = useCallback((body: HTMLElement, el: HTMLElement) => {
    const bodyRect = body.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    return elRect.top - bodyRect.top + body.scrollTop;
  }, []);

  const smoothScrollTo = (el: HTMLElement, top: number) => {
    try {
      el.scrollTo({ top, behavior: "smooth" });
    } catch {
      el.scrollTop = top;
    }
  };

  const scrollToCategory = (id: string) => {
    const body = bodyRef.current;
    const el = body?.querySelector<HTMLElement>(`[data-emojicat="${id}"]`);
    if (body && el) {
      setActive(id);
      smoothScrollTo(body, Math.max(0, offsetInBody(body, el) - 4));
    }
  };

  const handleScroll = () => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const body = bodyRef.current;
      if (!body) return;
      let current = allSectionIds[0] ?? firstSectionId;
      for (const id of allSectionIds) {
        const el = body.querySelector<HTMLElement>(`[data-emojicat="${id}"]`);
        if (el && offsetInBody(body, el) - body.scrollTop <= 14) current = id;
      }
      setActive((prev) => (prev === current ? prev : current));
    });
  };

  const handleStandardHover = useCallback((char: string, catName: string) => {
    // A custom emoji in the recents row is inspected as the artwork it is.
    const code = customEmojiShortcode(char);
    const def = code ? resolveCustomEmoji(code) : null;
    if (code && def) {
      setHovered({
        token: code,
        title: char,
        subtitle: `${def.label} · ${def.packTitle}`,
        isCustom: true,
      });
      return;
    }
    setHovered({
      token: char,
      title: char,
      subtitle: catName,
      isCustom: false,
    });
  }, []);

  return (
    <div className="w-full select-none overflow-hidden rounded-2xl border border-line/70 bg-pop/96 shadow-pop backdrop-blur-sm">
      {/* Search Bar */}
      <div className="p-2 pb-1.5">
        <div className="relative">
          <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-fog">
            <SearchMini />
          </span>
          <input
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            placeholder={placeholder ?? TAB_PLACEHOLDER[tab]}
            aria-label={TAB_PLACEHOLDER[tab]}
            className="w-full rounded-xl border border-line/70 bg-inset/60 py-2 ps-9 pe-9 text-[13px] text-ink placeholder:text-fog outline-none transition-colors focus:border-accent/60 focus:bg-canvas/70"
          />
          {query && (
            <button
              type="button"
              onClick={clearSearch}
              aria-label={translateStaticLabel("Clear search")}
              className="absolute end-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover-2 hover:text-ink"
            >
              <CloseSmall />
            </button>
          )}
        </div>
      </div>

      {/* Segmented Glass Top Switcher: Emoji · Stickers · GIFs */}
      {hasTabs && (
        <div
          className="grid grid-cols-3 gap-1 border-b border-line/50 bg-inset/40 p-1.5"
          role="tablist"
          aria-label={translateStaticLabel("Picker sections")}
        >
          {(["emoji", "stickers", "gifs"] as PickerTab[])
            .filter((t) => t === "emoji" || (t === "stickers" ? !!onPickSticker : !!onPickGif))
            .map((t) => {
              const isSelected = tab === t;
              return (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => switchTab(t)}
                  className={`relative flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-[12px] font-bold transition-colors ${
                    isSelected
                      ? "bg-panel text-ink shadow-sm ring-1 ring-line/60"
                      : "text-fog hover:bg-hover-2/60 hover:text-ink"
                  }`}
                >
                  {t === "emoji" ? (
                    <PickerCategoryIcon id="smileys" size={14} className={isSelected ? "text-accent" : ""} />
                  ) : t === "stickers" ? (
                    <StickerTabIcon size={14} className={isSelected ? "text-accent" : ""} />
                  ) : (
                    <GifTabIcon size={14} className={isSelected ? "text-accent" : ""} />
                  )}
                  <span>{TAB_LABELS[t]}</span>
                  {isSelected && (
                    <span className="abs-center-x tab-indicator-anim absolute -bottom-[2px] h-[2.5px] w-6 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
        </div>
      )}

      {/* Stickers & GIFs Tabs */}
      {tab === "stickers" && onPickSticker && (
        <StickerPanel query={query} onPick={onPickSticker} bodyHeight={bodyHeight} />
      )}
      {tab === "gifs" && onPickGif && (
        <GifPanel query={query} onPick={onPickGif} bodyHeight={bodyHeight} />
      )}

      {/* Quick Reactions Strip (when used as reaction or composer quick bar) */}
      {tab === "emoji" && quickRow && !searching && (
        <div className="flex items-center gap-0.5 border-y border-line/50 bg-inset/25 px-2 py-1">
          {onPickSuper ? (
            <button
              type="button"
              onClick={() => setSuperMode((v) => !v)}
              title="Toggle Free Super Reaction (glowing burst reaction)"
              className={`me-1 inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-bold uppercase tracking-wide transition ${
                superMode
                  ? "bg-gradient-to-r from-amber-500 to-fuchsia-500 text-white shadow-sm"
                  : "border border-amber-400/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
              }`}
            >
              <BoltZapIcon size={11} />
              <span>Super</span>
            </button>
          ) : (
            <span className="me-1.5 shrink-0 ps-0.5 text-[10px] font-bold uppercase tracking-wider text-fog">
              <PersianText text={"Quick"} />
            </span>
          )}
          <div className="flex min-w-0 flex-1 items-center justify-between overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {quickRow.map((e) => (
              <EmojiButton key={e} char={e} size="sm" onClick={pickEmoji} />
            ))}
          </div>
        </div>
      )}

      {/*
       * Custom packs, available as REACTIONS.
       *
       * The pack grid below already renders these, and clicking one puts the
       * `:shortcode:` token into the composer — which is right for a message and
       * wrong for a reaction, where the token would have to be parsed again on
       * every render of every pill. The server stores the shortcode as the
       * reaction's emoji, and `MessageList` resolves it back to the animated art,
       * so a reaction picked here is the same object the pack grid draws, one
       * tap shorter.
       */}
      {tab === "emoji" && quickRow && !searching && emojiPacks.length > 0 && (
        <div className="flex items-center gap-0.5 overflow-x-auto border-b border-line/50 bg-inset/15 px-2 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <span className="me-1.5 shrink-0 ps-0.5 text-[10px] font-bold uppercase tracking-wider text-fog">
            <PersianText text={"Packs"} />
          </span>
          {emojiPacks.slice(0, 2).flatMap((pack) =>
            pack.items.slice(0, 10).map((it) => (
              <button
                key={`${pack.id}-${it.shortcode}`}
                type="button"
                title={`:${it.shortcode}: — ${it.label}`}
                aria-label={`React with :${it.shortcode}:`}
                onClick={() => pickEmoji(`:${it.shortcode}:`)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition hover:scale-110 hover:bg-hover-2 active:scale-95"
              >
                <CustomEmojiInline shortcode={it.shortcode} size={22} />
              </button>
            ))
          )}
        </div>
      )}

      {/* Dual-Pane Discord × Telegram Emoji Studio */}
      {tab === "emoji" && (
        <div className="flex min-h-0">
          {/* Left Vertical Category & Custom Pack Rail */}
          {!searching && (
            <div
              className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-e border-line/50 bg-inset/35 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              style={{ maxHeight: bodyHeight }}
            >
              {recentChars.length > 0 && (
                <RailButton
                  active={active === RECENT_ID}
                  title="Frequently used"
                  onClick={() => scrollToCategory(RECENT_ID)}
                >
                  <PickerCategoryIcon id={RECENT_ID} size={16} />
                </RailButton>
              )}

              {/* Custom Nitro / TG Pack Shortcuts */}
              {emojiPacks.map((pack) => {
                const secId = `pack-${pack.id}`;
                const isAct = active === secId;
                return (
                  <button
                    key={pack.id}
                    type="button"
                    title={pack.title}
                    aria-label={pack.title}
                    onClick={() => scrollToCategory(secId)}
                    className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
                      isAct
                        ? "bg-accent/18 text-accent ring-1 ring-accent/40"
                        : "text-fuchsia-300/80 hover:bg-hover-2 hover:text-fuchsia-200"
                    }`}
                  >
                    {pack.items[0] ? (
                      <CustomEmojiInline shortcode={pack.items[0].shortcode} size={20} />
                    ) : (
                      <PackEmblemIcon packId={pack.id} size={15} />
                    )}
                  </button>
                );
              })}

              <span className="my-0.5 h-px w-5 bg-line/60" aria-hidden="true" />

              {/* Standard Category Vector Icons */}
              {baseSections.map((cat) => (
                <RailButton
                  key={cat.id}
                  active={active === cat.id}
                  title={cat.name}
                  onClick={() => scrollToCategory(cat.id)}
                >
                  <PickerCategoryIcon id={cat.id} size={16} />
                </RailButton>
              ))}

              <span className="my-0.5 h-px w-5 bg-line/60" aria-hidden="true" />

              <button
                type="button"
                onClick={() => setPackMakerOpen(true)}
                title="Create custom emoji pack"
                aria-label="Create custom emoji pack"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-accent/40 text-accent transition hover:bg-accent/15"
              >
                <PlusMini />
              </button>
            </div>
          )}

          {/* Scrollable Emoji & Custom Pack Grid */}
          <div
            ref={bodyRef}
            onScroll={handleScroll}
            className="emoji-scroll min-w-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2 [touch-action:pan-y]"
            style={{ maxHeight: bodyHeight }}
          >
            {searching ? (
              (() => {
                const qLower = query.trim().toLowerCase();
                const customMatches = emojiPacks
                  .flatMap((p) => p.items)
                  .filter(
                    (it) =>
                      it.shortcode.toLowerCase().includes(qLower) ||
                      it.label.toLowerCase().includes(qLower)
                  );
                if (results.length === 0 && customMatches.length === 0) {
                  return (
                    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-fog">
                      <SearchEmptyGraphic size={40} />
                      <p className="text-xs font-medium text-fog">No emoji found for “{query}”</p>
                    </div>
                  );
                }
                return (
                  <>
                    {customMatches.length > 0 && (
                      <div className="mb-3">
                        <div className="mb-1 flex items-center gap-1.5 px-1 text-[10px] font-bold uppercase tracking-wider text-accent">
                          <SparklePrismIcon size={12} />
                          <span>Animated Custom Emojis</span>
                        </div>
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))] justify-items-center gap-1">
                          {customMatches.map((it) => (
                            <button
                              key={it.shortcode}
                              type="button"
                              title={`:${it.shortcode}:`}
                              onMouseEnter={() =>
                                setHovered({
                                  token: it.shortcode,
                                  title: `:${it.shortcode}:`,
                                  subtitle: it.packTitle,
                                  isCustom: true,
                                })
                              }
                              onClick={() => pickEmoji(`:${it.shortcode}:`)}
                              aria-label={`Insert ${it.label}`}
                              className="flex h-11 w-11 items-center justify-center rounded-xl transition hover:scale-110 hover:bg-hover-2"
                            >
                              <CustomEmojiInline shortcode={it.shortcode} size={25} />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {results.length > 0 && (
                      <div>
                        <div className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wider text-fog">
                          <PersianText text={"Results"} />
                        </div>
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))] justify-items-center gap-0.5">
                          {results.map(({ char }) => (
                            <EmojiButton
                              key={char}
                              char={char}
                              onClick={pickEmoji}
                              onHover={(c) => handleStandardHover(c, "Search result")}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()
            ) : (
              <>
                {/* 1. Frequently Used (if any) */}
                {recentChars.length > 0 && (
                  <EmojiSection
                    id={RECENT_ID}
                    name="Frequently used"
                    emojis={recentChars}
                    onPick={pickEmoji}
                    onHover={handleStandardHover}
                    onClear={() => clearRecent(recentKind)}
                  />
                )}

                {/* 2. Custom Animated Nitro & TG Packs */}
                {emojiPacks.map((pack, packIndex) => (
                  <section
                    key={pack.id}
                    data-emojicat={`pack-${pack.id}`}
                    className={`mb-2.5 rounded-xl border border-line/50 p-2 ${["bg-blue-500/10", "bg-fuchsia-500/10", "bg-emerald-500/10", "bg-amber-500/10"][packIndex % 4]}`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <PackEmblemIcon packId={pack.id} size={13} className="shrink-0 text-accent" />
                        <span className="truncate text-[11px] font-bold text-ink">{pack.title}</span>
                      </div>
                      {pack.id === emojiPacks[0]?.id && (
                        <button
                          type="button"
                          onClick={() => setPackMakerOpen(true)}
                          className="shrink-0 rounded-md bg-hover-2 px-1.5 py-0.5 text-[10px] font-semibold text-mist transition hover:text-ink"
                        >
                          + Pack
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))] justify-items-center gap-1">
                      {pack.items.map((it) => (
                        <button
                          key={it.shortcode}
                          type="button"
                          title={`:${it.shortcode}: — ${it.label}`}
                          onMouseEnter={() =>
                            setHovered({
                              token: it.shortcode,
                              title: `:${it.shortcode}:`,
                              subtitle: `${it.label} · ${pack.title}`,
                              isCustom: true,
                            })
                          }
                          onClick={() => pickEmoji(`:${it.shortcode}:`)}
                          aria-label={`Insert ${it.label}`}
                          className="flex h-11 w-11 items-center justify-center rounded-xl transition hover:scale-115 hover:bg-hover-2 active:scale-95"
                        >
                          <CustomEmojiInline shortcode={it.shortcode} size={25} />
                        </button>
                      ))}
                    </div>
                  </section>
                ))}

                {/* 3. Standard Unicode Categories */}
                {baseSections.map((section) => (
                  <EmojiSection
                    key={section.id}
                    id={section.id}
                    name={section.name}
                    emojis={section.emojis}
                    onPick={pickEmoji}
                    onHover={handleStandardHover}
                  />
                ))}
              </>
            )}
          </div>
        </div>
      )}

      {/* Discord-Style Live Inspector Footer (Emoji Tab — desktop/tablet hover) */}
      {tab === "emoji" && (
        <div className="hidden h-9 items-center justify-between gap-2 border-t border-line/60 bg-inset/45 px-3 text-xs sm:flex">
          <div className="flex min-w-0 items-center gap-2">
            {hovered ? (
              <>
                {hovered.isCustom ? (
                  <CustomEmojiInline shortcode={hovered.token} size={22} />
                ) : (
                  <span className="text-lg leading-none">{hovered.token}</span>
                )}
                <span className="truncate font-bold text-ink">{hovered.title}</span>
                <span className="truncate text-[11px] text-fog">{hovered.subtitle}</span>
              </>
            ) : (
              <>
                <SparklePrismIcon size={14} className="shrink-0 text-accent" />
                <span className="truncate text-[11px] font-medium text-fog">
                  Hover any emoji to inspect
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPackMakerOpen(true)}
            className="shrink-0 rounded-lg border border-line/70 bg-panel/80 px-2 py-0.5 text-[10px] font-semibold text-mist transition hover:border-accent/40 hover:text-accent"
          >
            + Studio
          </button>
        </div>
      )}

      <PackMakerModal open={packMakerOpen} onClose={() => setPackMakerOpen(false)} />
    </div>
  );
}

function RailButton({
  active,
  title,
  onClick,
  children,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${
        active
          ? "bg-accent/16 text-accent ring-1 ring-accent/35"
          : "text-fog hover:bg-hover-2 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function SearchMini() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function CloseSmall() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function PlusMini() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
