"use client";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { Popover } from "@/components/ui/Popover";
import {
  EMOJI_CATEGORIES,
  loadRecentEmoji,
  pushRecentEmoji,
  searchEmoji,
  type EmojiEntry,
} from "@/lib/emoji";

/**
 * The full emoji picker: category tabs, sticky section headings, keyword search
 * and a "recently used" row backed by localStorage.
 *
 * Layout notes that matter for "visible on every device":
 *   • the panel is rendered in a portal and clamped to the viewport by Popover,
 *     so it is never clipped by the composer or the thread
 *   • its width is `min(352px, 100vw - 20px)` and the grid uses auto-fill, so
 *     the same component gives 8 columns on a desktop and 6 on a 320px phone
 *     without a media query
 *   • its height is capped against `100dvh` (dynamic viewport height), which is
 *     what keeps it above the mobile browser's collapsing address bar
 *   • every glyph is rendered in an explicit emoji font stack — see .emoji-glyph
 *     in globals.css — so it stays colourful on Linux/Windows too
 */
export interface EmojiPickerProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onPick: (emoji: string) => void;
  prefer?: "top" | "bottom";
  align?: "center" | "start" | "end";
  title?: string;
}

export function EmojiPicker(props: EmojiPickerProps) {
  // The body is mounted only while open, so search text, the active tab and the
  // "recently used" row are seeded fresh on each open by useState initialisers
  // instead of being reset by an effect.
  if (!props.open) return null;
  return <EmojiPickerBody {...props} />;
}

function EmojiPickerBody({
  anchorRef,
  onClose,
  onPick,
  prefer = "top",
  align = "end",
  title = "Emoji",
}: EmojiPickerProps) {
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmoji());
  const [activeCat, setActiveCat] = useState<string>(EMOJI_CATEGORIES[0].id);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // Suppresses scroll-spy while a tab click is animating the scroll.
  const scrollLock = useRef(false);

  const results = useMemo(() => (query.trim() ? searchEmoji(query) : null), [query]);

  const choose = useCallback(
    (char: string) => {
      setRecent(pushRecentEmoji(char));
      onPick(char);
    },
    [onPick]
  );

  const jumpTo = (id: string) => {
    setActiveCat(id);
    const el = sectionRefs.current[id];
    const scroller = scrollRef.current;
    if (!el || !scroller) return;
    scrollLock.current = true;
    scroller.scrollTo({ top: el.offsetTop - 4, behavior: "smooth" });
    window.setTimeout(() => (scrollLock.current = false), 400);
  };

  // Scroll-spy: highlight the tab whose section is at the top of the viewport.
  const onScroll = () => {
    if (scrollLock.current || results) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const y = scroller.scrollTop + 8;

    let current = EMOJI_CATEGORIES[0].id;
    for (const cat of EMOJI_CATEGORIES) {
      const el = sectionRefs.current[cat.id];
      if (el && el.offsetTop <= y) current = cat.id;
    }
    if (current !== activeCat) setActiveCat(current);
  };

  return (
    <Popover
      open
      anchorRef={anchorRef}
      onClose={onClose}
      prefer={prefer}
      align={align}
      gap={10}
      margin={10}
      label={title}
    >
      <div className="emoji-picker">
        {/* Search */}
        <div className="emoji-picker-search">
          <SearchIcon />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search emoji"
            aria-label="Search emoji"
            className="emoji-picker-input"
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="emoji-picker-clear"
            >
              <XIcon />
            </button>
          )}
        </div>

        {/* Category tabs — hidden while searching, since results are unsorted */}
        {!results && (
          <div className="emoji-tabs" role="tablist" aria-label="Emoji categories">
            {recent.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={activeCat === "recent"}
                onClick={() => jumpTo("recent")}
                className={`emoji-tab ${activeCat === "recent" ? "is-active" : ""}`}
                title="Recently used"
              >
                <ClockIcon />
              </button>
            )}
            {EMOJI_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={activeCat === cat.id}
                onClick={() => jumpTo(cat.id)}
                className={`emoji-tab ${activeCat === cat.id ? "is-active" : ""}`}
                title={cat.label}
              >
                <span className="emoji-glyph">{cat.icon}</span>
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div ref={scrollRef} onScroll={onScroll} className="emoji-picker-body">
          {results ? (
            results.length > 0 ? (
              <Section title={`Results for “${query.trim()}”`}>
                <Grid entries={results} onPick={choose} />
              </Section>
            ) : (
              <p className="emoji-empty">
                No emoji match “{query.trim()}”.
                <span>Try “fire”, “heart” or “party”.</span>
              </p>
            )
          ) : (
            <>
              {recent.length > 0 && (
                <div
                  ref={(el) => {
                    sectionRefs.current["recent"] = el;
                  }}
                >
                  <Section title="Recently used">
                    <Grid
                      entries={recent.map((char) => ({ char, keywords: "" }))}
                      onPick={choose}
                    />
                  </Section>
                </div>
              )}

              {EMOJI_CATEGORIES.map((cat) => (
                <div
                  key={cat.id}
                  ref={(el) => {
                    sectionRefs.current[cat.id] = el;
                  }}
                >
                  <Section title={cat.label}>
                    <Grid entries={cat.emojis} onPick={choose} />
                  </Section>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </Popover>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="emoji-section">
      <h3 className="emoji-section-title">{title}</h3>
      {children}
    </section>
  );
}

function Grid({
  entries,
  onPick,
}: {
  entries: EmojiEntry[];
  onPick: (char: string) => void;
}) {
  return (
    <div className="emoji-grid">
      {entries.map((entry, i) => (
        <button
          key={`${entry.char}-${i}`}
          type="button"
          onClick={() => onPick(entry.char)}
          className="emoji-cell"
          title={entry.keywords.split(" ")[0] || entry.char}
          aria-label={entry.keywords.split(" ")[0] || entry.char}
        >
          <span className="emoji-glyph">{entry.char}</span>
        </button>
      ))}
    </div>
  );
}

function SearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-fog">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}
function XIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
