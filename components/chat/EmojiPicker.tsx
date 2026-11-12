"use client";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { EMOJI_CATEGORIES, searchEmojis } from "@/lib/emoji-data";
import { clearRecent, mergeQuickReactions, recordRecent, useRecent, type RecentKind } from "@/lib/recent-picks";
import { GifPanel, StickerPanel, type GifPick, type StickerPick } from "./StickerGifPanels";

/**
 * The reusable, categorized emoji picker.
 *
 *   • emoji are grouped into browsable categories with a tab strip,
 *   • a search box understands meaning ("love", "party", "food"), not just glyphs,
 *   • the grid is built with CSS auto-fill so cells stay a comfortable tap size on
 *     every screen and reflow instead of overflowing,
 *   • it only renders the emoji that actually exist (no gaps / tofu from "range"
 *     dumps), which is also why it looks consistent across devices.
 *
 * 873 emoji is a lot of DOM, so the grid leans on two things to stay instant:
 * memoized sections/buttons (typing in the search box must not rebuild the
 * browsable grid) and `content-visibility: auto` per section, which lets the
 * browser skip painting the sections that are below the fold.
 */

const RECENT_ID = "recent";

const CATEGORY_GLYPHS: Record<string, string> = {
  [RECENT_ID]: "🕘",
  smileys: "😀",
  gestures: "👍",
  hearts: "❤️",
  animals: "🐶",
  food: "🍕",
  activity: "⚽",
  travel: "✈️",
  objects: "💡",
  symbols: "💯",
  flags: "🌍",
};

const searchTerms = (query: string) =>
  searchEmojis(query).map((e) => ({ char: e }));

/** Some sections were hand-picked with the odd repeated glyph; render each once. */
function uniqueEmojis(list: string[]): string[] {
  return Array.from(new Set(list));
}

export const EmojiButton = React.memo(function EmojiButton({
  char,
  label,
  onClick,
  size = "md",
}: {
  char: string;
  label?: string;
  onClick: (char: string) => void;
  size?: "sm" | "md";
}) {
  const dim = size === "sm" ? "h-8 w-8 text-xl" : "h-10 w-10 text-2xl";
  return (
    <button
      type="button"
      onClick={() => onClick(char)}
      title={label || char}
      aria-label={label || char}
      className={`emoji-btn flex select-none items-center justify-center rounded-xl leading-none transition-transform duration-100 hover:scale-110 hover:bg-hover-2 active:scale-95 ${dim}`}
    >
      <span className="leading-none">{char}</span>
    </button>
  );
});

const EmojiSection = React.memo(function EmojiSection({
  id,
  name,
  emojis,
  onPick,
  onClear,
}: {
  id: string;
  name: string;
  emojis: string[];
  onPick: (char: string) => void;
  /** Present on the "Frequently used" section only. */
  onClear?: () => void;
}) {
  return (
    <section
      data-emojicat={id}
      className="mb-2 last:mb-0"
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 260px" }}
    >
      <h3 className="sticky -top-1.5 z-[1] mb-1 flex items-center justify-between rounded-lg bg-pop/95 px-1 py-1 text-[11px] font-semibold uppercase tracking-wide text-fog backdrop-blur-sm">
        <span>{name}</span>
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="rounded px-1 text-[10px] font-medium normal-case tracking-normal text-fog hover:text-ink"
          >
            Clear
          </button>
        )}
      </h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] justify-items-center gap-0.5">
        {emojis.map((e) => (
          <EmojiButton key={e} char={e} onClick={onPick} />
        ))}
      </div>
    </section>
  );
});

export type PickerTab = "emoji" | "stickers" | "gifs";

const TAB_LABELS: Record<PickerTab, string> = { emoji: "Emoji", stickers: "Stickers", gifs: "GIFs" };
const TAB_PLACEHOLDER: Record<PickerTab, string> = {
  emoji: "Search emoji",
  stickers: "Search stickers",
  gifs: "Search GIPHY & Tenor",
};

export function EmojiPickerPanel({
  onPick,
  quick,
  bodyHeight = "min(46vh, 380px)",
  placeholder,
  recentKind = "emoji",
  onPickSticker,
  onPickGif,
}: {
  /** Called with the chosen emoji character. */
  onPick: (char: string) => void;
  /** Optional quick-reactions row shown above the grid (defaults; recents are merged in). */
  quick?: string[];
  /** CSS height for the scrollable grid body. */
  bodyHeight?: string;
  placeholder?: string;
  /** Which "frequently used" list this picker reads from and records into. */
  recentKind?: Extract<RecentKind, "emoji" | "reaction">;
  /** When given, a Stickers tab is shown. */
  onPickSticker?: (pick: StickerPick) => void;
  /** When given, a GIFs tab is shown. */
  onPickGif?: (pick: GifPick) => void;
}) {
  const translateStaticLabel = usePersianText();
  const hasTabs = !!onPickSticker || !!onPickGif;
  const [tab, setTab] = useState<PickerTab>("emoji");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string>(EMOJI_CATEGORIES[0].id);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const recent = useRecent(recentKind);
  const recentChars = useMemo(() => recent.map((e) => e.id), [recent]);
  const quickRow = useMemo(() => (quick ? mergeQuickReactions(recent, quick, quick.length) : null), [quick, recent]);

  const pickEmoji = useCallback(
    (char: string) => {
      onPick(char);
      recordRecent(recentKind, char);
    },
    [onPick, recentKind]
  );

  const searching = query.trim().length > 0;

  const results = useMemo(() => (searching ? searchTerms(query) : []), [query, searching]);

  /** Precomputed once: each category's glyphs with duplicates removed. */
  const baseSections = useMemo(
    () => EMOJI_CATEGORIES.map((cat) => ({ id: cat.id, name: cat.name, emojis: uniqueEmojis(cat.emojis) })),
    []
  );
  /** "Frequently used" goes first, like Telegram, but only once there is something in it. */
  const sections = useMemo(
    () =>
      recentChars.length
        ? [{ id: RECENT_ID, name: "Frequently used", emojis: recentChars }, ...baseSections]
        : baseSections,
    [baseSections, recentChars]
  );
  const firstSectionId = sections[0].id;

  const changeQuery = (value: string) => {
    setQuery(value);
    if (!value.trim()) setActive(firstSectionId);
  };

  const clearSearch = () => {
    setQuery("");
    setActive(firstSectionId);
  };

  const switchTab = (next: PickerTab) => {
    if (next === tab) return;
    setTab(next);
    setQuery("");
    setActive(firstSectionId);
  };

  /** Offset of a category header inside the scroll body's content. */
  const offsetInBody = useCallback((body: HTMLElement, el: HTMLElement) => {
    const bodyRect = body.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    return elRect.top - bodyRect.top + body.scrollTop;
  }, []);

  /**
   * Scroll the grid to a category. `scrollTo({behavior})` is not implemented
   * everywhere (older Safari accepts only scrollTo(x, y)), so fall back to
   * assigning scrollTop rather than throwing inside a click handler.
   */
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

  // Keep the highlighted tab in sync with the grid, at most once per frame.
  const handleScroll = () => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const body = bodyRef.current;
      if (!body) return;
      let current = firstSectionId;
      for (const cat of sections) {
        const el = body.querySelector<HTMLElement>(`[data-emojicat="${cat.id}"]`);
        if (el && offsetInBody(body, el) - body.scrollTop <= 12) current = cat.id;
      }
      setActive((prev) => (prev === current ? prev : current));
    });
  };

  return (
    <div className="w-full select-none overflow-hidden rounded-2xl border border-line/60 bg-pop/95 shadow-pop backdrop-blur-xl">
      {/* Emoji / Stickers / GIFs switcher */}
      {hasTabs && (
        <div className="flex gap-1 px-2 pt-2" role="tablist" aria-label={translateStaticLabel("Picker sections")}>
          {(["emoji", "stickers", "gifs"] as PickerTab[])
            .filter((t) => t === "emoji" || (t === "stickers" ? !!onPickSticker : !!onPickGif))
            .map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => switchTab(t)}
                className={`flex-1 rounded-lg py-1.5 text-[12px] font-semibold transition-colors ${
                  tab === t ? "bg-accent/15 text-accent" : "text-fog hover:bg-hover-2 hover:text-ink"
                }`}
              >
                {TAB_LABELS[t]}
              </button>
            ))}
        </div>
      )}

      {/* Search + category tabs (fixed header, never scrolls away) */}
      <div className="flex flex-col gap-1 p-2 pb-1.5">
        <div className="relative">
          <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-fog">
            <SearchMini />
          </span>
          <input
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            placeholder={placeholder ?? TAB_PLACEHOLDER[tab]}
            aria-label={TAB_PLACEHOLDER[tab]}
            className="w-full rounded-xl border border-line bg-canvas/50 py-2 ps-9 pe-9 text-sm text-ink placeholder:text-fog outline-none transition-colors focus:border-accent/50"
          />
          {query && (
            <button
              onClick={clearSearch}
              aria-label={translateStaticLabel("Clear search")}
              className="absolute end-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover-2 hover:text-ink"
            >
              <CloseSmall />
            </button>
          )}
        </div>

        {tab === "emoji" && !searching && (
          <div className="flex gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {sections.map((cat) => {
              const isActive = active === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  title={cat.name}
                  aria-label={cat.name}
                  onClick={() => scrollToCategory(cat.id)}
                  className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[20px] transition-colors ${
                    isActive ? "bg-hover-2" : "hover:bg-hover-2"
                  }`}
                >
                  <span className="leading-none">{CATEGORY_GLYPHS[cat.id] ?? cat.emojis[0]}</span>
                  {isActive && (
                    <span className="abs-center-x tab-indicator-anim absolute -bottom-[3px] h-[3px] w-5 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {tab === "stickers" && onPickSticker && (
        <StickerPanel query={query} onPick={onPickSticker} bodyHeight={bodyHeight} />
      )}
      {tab === "gifs" && onPickGif && (
        <GifPanel query={query} onPick={onPickGif} bodyHeight={bodyHeight} />
      )}

      {tab === "emoji" && quickRow && !searching && (
        <div className="flex items-center gap-0.5 border-y border-line/60 px-2 py-1.5">
          <span className="me-1 shrink-0 text-[11px] font-medium uppercase tracking-wide text-fog">
            <PersianText text={"Quick"} />
          </span>
          {quickRow.map((e) => (
            <EmojiButton key={e} char={e} size="sm" onClick={pickEmoji} />
          ))}
        </div>
      )}

      {/* Grid body — this is the scroller; scrolling inside it must not close the popover */}
      {tab === "emoji" && (
      <div
        ref={bodyRef}
        onScroll={handleScroll}
        className="emoji-scroll overflow-y-auto overscroll-contain px-2 py-1.5 [touch-action:pan-y]"
        style={{ maxHeight: bodyHeight }}
      >
        {searching ? (
          <>
            {results.length === 0 ? (
              <div className="flex flex-col items-center gap-1 px-2 py-8 text-center">
                <span className="text-3xl">🔎</span>
                <p className="text-sm text-fog">No emoji found for “{query}”</p>
              </div>
            ) : (
              <>
                <div className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wide text-fog">
                  <PersianText text={"Results"} />
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] justify-items-center gap-0.5">
                  {results.map(({ char }) => (
                    <EmojiButton key={char} char={char} onClick={pickEmoji} />
                  ))}
                </div>
              </>
            )}
          </>
        ) : (
          sections.map((section) => (
            <EmojiSection
              key={section.id}
              id={section.id}
              name={section.name}
              emojis={section.emojis}
              onPick={pickEmoji}
              onClear={section.id === RECENT_ID ? () => clearRecent(recentKind) : undefined}
            />
          ))
        )}
      </div>
      )}
    </div>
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
