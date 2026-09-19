"use client";
import { useEffect, useRef, type RefObject } from "react";

/**
 * Can the browser size the composer to its content on its own
 * (`field-sizing: content`, Chromium 123+)? Checked once: the answer never
 * changes within a session, and asking on every keystroke would be silly.
 */
let fieldSizingSupport: boolean | null = null;
export function supportsFieldSizing(): boolean {
  if (fieldSizingSupport === null) {
    fieldSizingSupport =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("field-sizing", "content");
  }
  return fieldSizingSupport;
}

/**
 * Grow the composer as the draft wraps to multiple lines (capped at `maxPx`).
 *
 * Where the browser can do this itself (`field-sizing: content`, set in
 * globals.css on `.composer-field`) nothing runs here at all. Elsewhere the
 * old "collapse to 0, read scrollHeight, set height" dance forced two
 * synchronous layouts of the whole page per keystroke — on a phone that was a
 * visible part of the typing lag. Now the collapse only happens when text was
 * removed (the one case where the box may need to shrink); growth is a single
 * read of scrollHeight, and the style is only written when it changes.
 */
export function useComposerAutogrow(
  inputRef: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  maxPx = 132
): void {
  const lastLength = useRef(0);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const shrank = draft.length < lastLength.current;
    lastLength.current = draft.length;
    if (supportsFieldSizing()) {
      if (el.style.height) el.style.height = "";
      return;
    }
    if (shrank || draft.length === 0) el.style.height = "0px";
    const next = `${Math.min(el.scrollHeight, maxPx)}px`;
    if (el.style.height !== next) el.style.height = next;
  }, [inputRef, draft, maxPx]);
}
