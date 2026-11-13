"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChats } from "@/lib/chat-queries";
import { chatTitle } from "@/lib/chat-format";
import { jump, isMod, isTypingTarget } from "@/components/use-jump";
import { countUsage } from "@/lib/usage-stats";

/**
 * ⌘K / Ctrl-K — one box that goes anywhere.
 *
 * The app had exactly two keyboard shortcuts before this (Ctrl in the image
 * editor, Space/K in the player). For a desktop user that is the difference
 * between an application and a web page: there was no way to reach a chat, a
 * setting or a section without the pointer.
 *
 * ── WHAT IT SEARCHES ────────────────────────────────────────────────────────
 * Chats (already loaded in the query cache, so this costs no request), the
 * app's surfaces (Music, Games, Contacts, Discover, Settings sections) and the
 * two profile actions people look for by name. Message search stays where it
 * is: it is a server query with filters, and faking it here would either be
 * slow or dishonest about what it can find.
 *
 * ── WHY IT IS A LIST, NOT A MENU ────────────────────────────────────────────
 * Arrow keys move, Enter opens, Escape closes. One list, one selection, no
 * submenus — the whole point is that the pointer is optional.
 */

type Item = {
  id: string;
  label: string;
  hint?: string;
  group: string;
  run: () => void;
};

const STATIC_ITEMS: Item[] = [
  { id: "new-chat", label: "New chat", hint: "Start a conversation", group: "Actions", run: () => jump.newChat() },
  { id: "edit-profile", label: "Edit profile", hint: "Name, bio and photo", group: "Actions", run: () => jump.profileEdit() },
  { id: "search-all", label: "Search messages, chats and people", hint: "⌘⇧F", group: "Actions", run: () => jump.searchAll() },
  { id: "search-chat", label: "Search this chat", hint: "⌘F", group: "Actions", run: () => jump.search() },
  { id: "shortcuts", label: "Keyboard shortcuts", hint: "?", group: "Actions", run: () => jump.shortcuts() },
  { id: "music", label: "Music", hint: "Browse, play, share", group: "Go to", run: () => jump.music() },
  { id: "games", label: "Games", hint: "Challenges and your record", group: "Go to", run: () => jump.games() },
  { id: "contacts", label: "Contacts", hint: "Your saved people", group: "Go to", run: () => jump.contacts() },
  { id: "discover", label: "Discover channels", hint: "Browse public channels", group: "Go to", run: () => jump.discover() },
  { id: "settings-account", label: "Settings · Account", group: "Settings", run: () => jump.settings("account") },
  { id: "settings-chat", label: "Settings · Chat settings", group: "Settings", run: () => jump.settings("chat") },
  { id: "settings-themes", label: "Settings · Themes", group: "Settings", run: () => jump.settings("themes") },
  { id: "settings-notifications", label: "Settings · Notifications", group: "Settings", run: () => jump.settings("notifications") },
  { id: "settings-privacy", label: "Settings · Privacy & security", group: "Settings", run: () => jump.settings("privacy") },
  { id: "settings-devices", label: "Settings · Devices", group: "Settings", run: () => jump.settings("devices") },
];

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  if (!open) return null;
  // Keyed on nothing special: the body owns the query, and it only exists
  // while the palette is open, so closing and reopening starts empty without
  // a state-resetting effect.
  return <PaletteBody onClose={() => onOpenChange(false)} />;
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const chats = useChats();

  const items = useMemo<Item[]>(() => {
    const chatItems: Item[] = (chats.data ?? []).map((c) => ({
      id: `chat-${c.id}`,
      label: chatTitle(c),
      hint: c.lastMessage?.content?.slice(0, 60) || undefined,
      group: "Chats",
      run: () => jump.chat(c.id),
    }));
    return [...STATIC_ITEMS, ...chatItems];
  }, [chats.data]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 12);
    // Prefix matches first: typing "mus" should put Music above a chat called
    // "Amusing Pictures". Everything else keeps the order it arrived in.
    const scored = items
      .map((item) => {
        const label = item.label.toLowerCase();
        const at = label.indexOf(q);
        if (at === -1) {
          const hintAt = item.hint?.toLowerCase().indexOf(q) ?? -1;
          return hintAt === -1 ? null : { item, score: 100 + hintAt };
        }
        return { item, score: at };
      })
      .filter((x): x is { item: Item; score: number } => x !== null)
      .sort((a, b) => a.score - b.score);
    return scored.slice(0, 20).map((s) => s.item);
  }, [items, query]);

  // The list gets shorter while the cursor stays put, so the selection is
  // clamped during render rather than corrected in an effect afterwards.
  const active = results.length === 0 ? 0 : Math.min(cursor, results.length - 1);

  useEffect(() => {
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, []);

  // Keep the selected row on screen while arrowing through a long list.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const close = useCallback(() => onClose(), [onClose]);

  const runItem = useCallback(
    (item: Item | undefined) => {
      if (!item) return;
      close();
      // After the palette unmounts, so a jump that opens a modal does not race
      // this component's focus restore.
      window.setTimeout(() => item.run(), 0);
    },
    [close]
  );

  let lastGroup = "";

  return (
    <div className="fixed inset-0 z-[120] flex items-start justify-center px-4 pt-[12vh]">
      <button
        type="button"
        aria-label="Close command palette"
        tabIndex={-1}
        onClick={close}
        className="fade-in absolute inset-0 cursor-default bg-[var(--mc-backdrop)]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="popover-in relative w-full max-w-lg overflow-hidden rounded-[var(--radius-md)] border border-line bg-pop shadow-modal"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <SearchGlyph />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                close();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => (results.length === 0 ? 0 : (c + 1) % results.length));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => (results.length === 0 ? 0 : (c - 1 + results.length) % results.length));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runItem(results[active]);
              }
            }}
            placeholder="Jump to a chat, setting or section…"
            aria-label="Search commands"
            className="h-12 w-full bg-transparent text-[14px] text-ink placeholder:text-fog focus:outline-none"
          />
          <kbd className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] font-semibold text-fog">
            esc
          </kbd>
        </div>
        <div ref={listRef} className="max-h-[min(56vh,420px)] overflow-y-auto py-1" role="listbox">
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-fog">Nothing matches that.</p>
          ) : (
            results.map((item, idx) => {
              const showGroup = item.group !== lastGroup;
              lastGroup = item.group;
              const isActive = idx === active;
              return (
                <React.Fragment key={item.id}>
                  {showGroup ? (
                    <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-fog">
                      {item.group}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-idx={idx}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => runItem(item)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-start transition-colors ${
                      isActive ? "bg-hover-2" : ""
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{item.label}</span>
                    {item.hint ? (
                      <span className="min-w-0 max-w-[45%] shrink-0 truncate text-[11px] text-fog">
                        {item.hint}
                      </span>
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Owns the shortcut. Mounted once by the shell; it renders nothing but the
 * palette and listens for ⌘K / Ctrl-K anywhere that is not a text field.
 */
export function CommandPaletteHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e) || e.key.toLowerCase() !== "k") return;
      // ⌘K inside a composer should still open the palette — that is the one
      // place people press it. It is ⌘K in a *plain* text field that is left
      // alone, because that combination is the browser's "search this page".
      if (isTypingTarget(e.target) && !(e.target as HTMLElement).closest("[data-composer]")) {
        return;
      }
      e.preventDefault();
      // 5.10 — the palette is the one surface whose whole value is "did people
      // find it", so opening it counts. The count is local and appendable; see
      // lib/usage-stats.
      if (!open) countUsage("palette.open");
      setOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // `open` is a dependency because the count above needs to know whether this
    // press is opening or closing the palette.
  }, [open]);
  return <CommandPalette open={open} onOpenChange={setOpen} />;
}

function SearchGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className="shrink-0 text-fog"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}
