"use client";
import { Trans, useT } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { Sheet, SheetHeader } from "@/components/ui/Sheet";

/**
 * `?` — one page that says what the keyboard can do.
 *
 * ── WHY A SHEET AND NOT SIX TOOLTIPS ────────────────────────────────────────
 * Shortcuts that are only documented in a README are shortcuts nobody uses. The
 * app now has ⌘K, ⌘F, j/k, Enter, Escape and the player's Space/K, and each of
 * them is discoverable only if you already know it exists. This is the single
 * place that answers "what can I press?" — and the palette's `?` row (and the
 * `?` key itself) is how you find it.
 *
 * ── WHY IT IS NEARLY EMPTY ──────────────────────────────────────────────────
 * A wall of undocumented chords is worse than none, so the list only contains
 * what actually works today. The last two rows are the honest ones: what the
 * app deliberately does NOT have a key for, so nobody hunts for it.
 *
 * ── WHY `?` IS IGNORED WHILE TYPING ─────────────────────────────────────────
 * A question mark is a character. Anywhere a caret can live it belongs to the
 * message you are writing, not to this dialog.
 */

const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["Ctrl / ⌘", "K"], label: "Jump to a chat, a section or a setting" },
      { keys: ["Ctrl / ⌘", "Shift", "F"], label: "Search messages, chats and people" },
      { keys: ["?"], label: "This list" },
      { keys: ["Esc"], label: "Close whatever is open" },
    ],
  },
  {
    title: "In the conversation list",
    rows: [
      { keys: ["j"], label: "Next conversation" },
      { keys: ["k"], label: "Previous conversation" },
      { keys: ["Enter"], label: "Open the selected one" },
      { keys: ["Shift", "F10"], label: "Chat actions (same as long-press)" },
    ],
  },
  {
    title: "In a conversation",
    rows: [
      { keys: ["Ctrl / ⌘", "F"], label: "Search this chat" },
      { keys: ["Enter"], label: "Send if enabled · Shift+Enter for a new line" },
      { keys: ["Esc"], label: "Close the search, picker or reply bar" },
    ],
  },
  {
    title: "Music",
    rows: [
      { keys: ["Space"], label: "Play / pause" },
      { keys: ["K"], label: "Play / pause" },
    ],
  },
];

const NOT_KEYS = [
  "No global “mute” — muting lives on the chat, not on a chord.",
  "No vim grammar (gg, counts, modes): a shortcut nobody can guess is not a shortcut.",
];

export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet open={open} onClose={onClose} label={t("Keyboard shortcuts")} maxWidth="md">
      <SheetHeader title={t("Keyboard shortcuts")} onClose={onClose} />
      <div className="px-4 pb-4">
        {GROUPS.map((group) => (
          <section key={group.title} className="mb-4 last:mb-0">
            <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-fog">
              {t(group.title)}
            </h3>
            <dl className="overflow-hidden rounded-[var(--radius-sm)] border border-line">
              {group.rows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 last:border-b-0"
                >
                  <dt className="min-w-0 text-[13px] text-ink">{t(row.label)}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {row.keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded border border-line bg-panel-2 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-mist"
                      >
                        {key}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <section>
          <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-fog">
            <Trans text="Not keys, on purpose" />
          </h3>
          <ul className="space-y-1 text-[12px] text-fog">
            {NOT_KEYS.map((line) => (
              <li key={line}>{t(line)}</li>
            ))}
          </ul>
        </section>
      </div>
    </Sheet>
  );
}

/**
 * Owns the `?` key, the palette's "Keyboard shortcuts" row and the state.
 * Mounted once by the shell, next to the palette — the two things that answer
 * "how do I get there".
 */
export function ShortcutsHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("matchat:open-shortcuts", onOpen);
    return () => window.removeEventListener("matchat:open-shortcuts", onOpen);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable === true);
      if (typing) return;
      if (e.key !== "?") return;
      e.preventDefault();
      setOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <ShortcutsSheet open={open} onClose={() => setOpen(false)} />;
}
