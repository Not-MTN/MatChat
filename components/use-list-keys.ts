"use client";
import { useEffect, useRef } from "react";
import { isMod, isTypingTarget } from "@/components/use-jump";

/**
 * `j` / `k` — move down and up the conversation list, `Enter` open.
 *
 * The command palette covers "go somewhere you can name". This covers the other
 * half: moving through a list you are already looking at. It is deliberately
 * the smallest possible version — no counts, no `gg`, no modes — because a
 * power-user grammar that nobody can guess is just a second, invisible UI.
 *
 * Three rules make it safe to install globally:
 *   - never while the caret is in a field (`isTypingTarget`),
 *   - never with a modifier held (⌘J is somebody else's shortcut),
 *   - never when the event was already handled by a list or a dialog above us.
 *
 * `Escape` in a thread is handled where the thread lives; this hook does not
 * pretend to own it.
 */
export function useChatListKeys({
  chatIds,
  activeId,
  onSelect,
  enabled = true,
}: {
  chatIds: string[];
  activeId: string | null;
  onSelect: (id: string) => void;
  enabled?: boolean;
}) {
  // The list, the selection and the select callback are all new identities on
  // most renders. Reading them through a ref keeps one listener installed for
  // the life of the sidebar instead of removing and re-adding it every tick.
  const latest = useRef({ chatIds, activeId, onSelect });
  useEffect(() => {
    latest.current = { chatIds, activeId, onSelect };
  });

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const { chatIds, activeId, onSelect } = latest.current;
      if (e.defaultPrevented || isMod(e) || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key !== "j" && key !== "k" && key !== "enter") return;
      if (chatIds.length === 0) return;
      // A dialog on top of the list owns Enter — let it have it.
      if (document.querySelector('[role="dialog"]')) return;

      if (key === "enter") {
        if (!activeId) return;
        e.preventDefault();
        onSelect(activeId);
        return;
      }
      e.preventDefault();
      const at = activeId ? chatIds.indexOf(activeId) : -1;
      // j from nowhere lands on the first row, k on the last: the cursor always
      // starts inside the list rather than one step outside it.
      const next =
        key === "j"
          ? at < 0
            ? 0
            : Math.min(chatIds.length - 1, at + 1)
          : at < 0
            ? chatIds.length - 1
            : Math.max(0, at - 1);
      const id = chatIds[next];
      if (id && id !== activeId) onSelect(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
