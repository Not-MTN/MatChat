"use client";
import { useEffect, useRef, type RefObject } from "react";

/**
 * Put the caret in the composer when the shell asks for it.
 *
 * The one caller that asks is the notification "Reply" action: it deep-links
 * to `/?chat=<id>&focus=1`, the thread opens, and the next thing that happens
 * should be typing. `token` is 0 for "nobody asked" and a new positive number
 * for each request, so the same chat can be asked for twice.
 *
 * Three details, each of which was a way for this to do nothing:
 *
 * • The "last answered" token starts at 0, not at the prop. The deep link opens
 *   the thread and asks for focus in the same update, so the chat window is
 *   MOUNTED with the token already bumped; remembering that first value as
 *   "already answered" is how the Reply action came to open the right thread
 *   and leave the caret nowhere.
 *
 * • A request counts as answered only once the caret has actually been placed,
 *   inside the timer. Marking it answered up front meant anything that re-ran
 *   the effect before the timer fired — React's development double invocation,
 *   a fast re-render — cancelled the focus and then found the request "done".
 *
 * • The focus is deferred a task because the textarea is not mounted yet on
 *   the render the request arrives in.
 */
export function useComposerFocusRequest(
  token: number,
  inputRef: RefObject<HTMLTextAreaElement | null>
): void {
  const answered = useRef(0);
  useEffect(() => {
    if (!token || token === answered.current) return;
    const id = window.setTimeout(() => {
      const input = inputRef.current;
      if (!input) return;
      answered.current = token;
      input.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [token, inputRef]);
}
