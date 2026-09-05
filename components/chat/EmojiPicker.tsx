"use client";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { EMOJI_CATEGORIES, searchEmojis } from "@/lib/emoji-data";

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

const CATEGORY_GLYPHS: Record<string, string> = {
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
      className={`emoji-btn flex select-none items-center justify-center rounded-xl leading-none transition-transform duration-100 hover:scale-110 hover:bg-white/[0.06] active:scale-95 ${dim}`}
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
}: {
  id: string;
  name: string;
  emojis: string[];
  onPick: (char: string) => void;
}) {
  return (
    <section
      data-emojicat={id}
      className="mb-2 last:mb-0"
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 260px" }}
    >
      <h3 className="sticky -top-1.5 z-[1] mb-1 rounded-lg bg-panel-2/95 px-1 py-1 text-[11px] font-semibold uppercase tracking-wide text-fog backdrop-blur-sm">
        {name}
      </h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] justify-items-center gap-0.5">
        {emojis.map((e) => (
          <EmojiButton key={e} char={e} onClick={onPick} />
        ))}
      </div>
    </section>
  );
});

export function EmojiPickerPanel({
  onPick,
  quick,
  bodyHeight = "min(46vh, 380px)",
  placeholder = "Search emoji",
}: {
  /** Called with the chosen emoji character. */
  onPick: (char: string) => void;
  /** Optional quick-reactions row shown above the grid. */
  quick?: string[];
  /** CSS height for the scrollable grid body. */
  bodyHeight?: string;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(EMOJI_CATEGORIES[0].id);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const searching = query.trim().length > 0;

  const results = useMemo(() => (searching ? searchTerms(query) : []), [query, searching]);

  /** Precomputed once: each category's glyphs with duplicates removed. */
  const sections = useMemo(
    () => EMOJI_CATEGORIES.map((cat) => ({ id: cat.id, name: cat.name, emojis: uniqueEmojis(cat.emojis) })),
    []
  );

  const changeQuery = (value: string) => {
    setQuery(value);
    if (!value.trim()) setActive(EMOJI_CATEGORIES[0].id);
  };

  const clearSearch = () => {
    setQuery("");
    setActive(EMOJI_CATEGORIES[0].id);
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
      let current = EMOJI_CATEGORIES[0].id;
      for (const cat of EMOJI_CATEGORIES) {
        const el = body.querySelector<HTMLElement>(`[data-emojicat="${cat.id}"]`);
        if (el && offsetInBody(body, el) - body.scrollTop <= 12) current = cat.id;
      }
      setActive((prev) => (prev === current ? prev : current));
    });
  };

  return (
    <div className="w-full select-none overflow-hidden rounded-2xl border border-line bg-panel-2/95 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.7)] backdrop-blur-xl">
      {/* Search + category tabs (fixed header, never scrolls away) */}
      <div className="flex flex-col gap-1 p-2 pb-1.5">
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fog">
            <SearchMini />
          </span>
          <input
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            placeholder={placeholder}
            aria-label="Search emoji"
            className="w-full rounded-xl border border-line bg-canvas/50 py-2 pl-9 pr-9 text-sm text-ink placeholder:text-fog outline-none transition-colors focus:border-accent/50"
          />
          {query && (
            <button
              onClick={clearSearch}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-fog transition-colors hover:bg-white/10 hover:text-ink"
            >
              <CloseSmall />
            </button>
          )}
        </div>

        {!searching && (
          <div className="flex gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {EMOJI_CATEGORIES.map((cat) => {
              const isActive = active === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  title={cat.name}
                  aria-label={cat.name}
                  onClick={() => scrollToCategory(cat.id)}
                  className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[20px] transition-colors ${
                    isActive ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"
                  }`}
                >
                  <span className="leading-none">{CATEGORY_GLYPHS[cat.id] ?? cat.emojis[0]}</span>
                  {isActive && (
                    <span className="absolute -bottom-[3px] left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {quick && !searching && (
        <div className="flex items-center gap-0.5 border-y border-line/60 px-2 py-1.5">
          <span className="mr-1 shrink-0 text-[11px] font-medium uppercase tracking-wide text-fog">
            Quick
          </span>
          {quick.map((e) => (
            <EmojiButton key={e} char={e} size="sm" onClick={onPick} />
          ))}
        </div>
      )}

      {/* Grid body — this is the scroller; scrolling inside it must not close the popover */}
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
                  Results
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] justify-items-center gap-0.5">
                  {results.map(({ char }) => (
                    <EmojiButton key={char} char={char} onClick={onPick} />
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
              onPick={onPick}
            />
          ))
        )}
      </div>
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
