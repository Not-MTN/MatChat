"use client";
import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * Inserting picked text (an emoji, a sticker's caption word) into the composer
 * at the CARET, leaving the caret after it.
 *
 * Appending to the end was wrong twice over: an emoji added to a half-written
 * sentence landed after the last character instead of where the person was
 * typing, and — while the picker was unmounted by the first keystroke — the end
 * of the box was the only place it could go.
 *
 * The pure half is separated out because it is the part with an opinion: the
 * selection arithmetic, the clamping when a field has been emptied by other
 * means, and the caret position that comes back. The hook half is only about
 * when to write it back.
 */
export function insertAtCaret(
  value: string,
  selection: { start: number | null; end: number | null } | null,
  insert: string
): { value: string; caret: number } {
  const start = selection?.start ?? null;
  const end = selection?.end ?? null;
  // No selection to speak of (never focused, or the field is gone): the text
  // goes on the end, which is what an empty composer would have given anyway.
  if (start == null) {
    const next = value + insert;
    return { value: next, caret: next.length };
  }
  // Clamp: the field can be shorter than the range it reported if the value was
  // replaced in between, and slicing past the end would drop the insert.
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end ?? from, value.length));
  const next = value.slice(0, from) + insert + value.slice(to);
  return { value: next, caret: from + insert.length };
}

/**
 * `insertIntoDraft` for a textarea: inserts at the caret and puts the caret back
 * after the inserted text.
 *
 * The caret is restored in an effect rather than in the insert itself: that runs
 * before React has written the new value into the textarea, and setting a
 * selection range against the old value is asking for an offset that is about to
 * move.
 */
export function useComposerCaret(
  inputRef: RefObject<HTMLTextAreaElement | null>,
  value: string,
  setValue: (next: string) => void
): (text: string) => void {
  const caretAfterInsert = useRef<number | null>(null);

  const insertIntoDraft = useCallback(
    (text: string) => {
      const el = inputRef.current;
      const next = insertAtCaret(
        value,
        el ? { start: el.selectionStart, end: el.selectionEnd } : null,
        text
      );
      caretAfterInsert.current = next.caret;
      setValue(next.value);
    },
    [inputRef, value, setValue]
  );

  useEffect(() => {
    const at = caretAfterInsert.current;
    if (at == null) return;
    caretAfterInsert.current = null;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(at, at);
  }, [value, inputRef]);

  return insertIntoDraft;
}
