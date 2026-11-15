"use client";
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/** Preserve the visible row when an older page is prepended, including virtual rows. */
export function useThreadAnchor(messages: unknown, scrollRef: RefObject<HTMLDivElement | null>,
  virtualRef: RefObject<{ offsetForMessage: (id: string) => number | null } | null>) {
  const pending = useRef<{ height: number; top: number; id: string | null; offset: number } | null>(null);
  const capture = useCallback((chatId: string) => {
    const el = scrollRef.current;
    if (!el || el.dataset.chatId !== chatId) return;
    const viewportTop = el.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"))
      .find((item) => item.getBoundingClientRect().bottom > viewportTop);
    pending.current = { height: el.scrollHeight, top: el.scrollTop, id: row?.dataset.messageId ?? null,
      offset: row ? row.getBoundingClientRect().top - viewportTop : 0 };
  }, [scrollRef]);
  useLayoutEffect(() => {
    const anchor = pending.current, el = scrollRef.current;
    if (!anchor || !el) return;
    pending.current = null;
    el.scrollTop = el.scrollHeight - anchor.height + anchor.top;
    if (!anchor.id) return;
    const id = anchor.id;
    // Move to the estimated offset without starting the virtualizer's own
    // scroll-to-index reconciliation, which would fight our corrections.
    const estimate = virtualRef.current?.offsetForMessage(id);
    if (estimate != null) el.scrollTop = estimate - anchor.offset;
    let frame = 0, attempts = 0, cancelled = false;
    const cancel = () => { cancelled = true; cancelAnimationFrame(frame); };
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancel();
    };
    const adjust = () => {
      if (cancelled) return;
      const row = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
      if (++attempts < 12) frame = requestAnimationFrame(adjust);
    };
    el.addEventListener("wheel", cancel, { once: true, passive: true });
    el.addEventListener("touchstart", cancel, { once: true, passive: true });
    window.addEventListener("keydown", onKey);
    frame = requestAnimationFrame(adjust);
    return () => { cancel(); el.removeEventListener("wheel", cancel); el.removeEventListener("touchstart", cancel); window.removeEventListener("keydown", onKey); };
  }, [messages, scrollRef, virtualRef]);
  return capture;
}
