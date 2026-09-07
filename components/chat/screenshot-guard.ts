"use client";
import { useEffect, useState } from "react";

/**
 * Best-effort screenshot/print guard for self-destructing media.
 *
 * What a web app CAN do:
 *   • conceal the content the moment the window loses focus or is hidden —
 *     this blanks it in OS app switchers, task-bar previews and most
 *     screen-capture tools that steal focus before capturing;
 *   • conceal on `beforeprint` and Ctrl/Cmd+P/S so "print to PDF" and
 *     "save page" capture nothing (a `@media print` rule in globals.css
 *     hides the bytes at the printer level too);
 *   • react to the PrintScreen key by concealing AND clobbering the clipboard
 *     (Windows copies the capture on keyup — we try to overwrite it);
 *   • block the context menu, drag-out and text selection on the media
 *     itself (done by the components that render protected media).
 *
 * What it CANNOT do: stop a true OS-level screenshot or a phone camera pointed
 * at the screen — no browser exposes that control. The honest contract is
 * "harder to save, impossible to keep": the server still deletes the bytes the
 * moment the window closes, so even a captured copy is all that survives.
 *
 * @param active the guard only listens while true (i.e. protected media is
 *               actually on screen).
 * @returns whether the content should be concealed right now.
 */
export function useScreenshotGuard(active: boolean): boolean {
  const [concealed, setConcealed] = useState(false);

  // Deactivating the guard clears the veil immediately, during render (the
  // React-sanctioned "adjust state when a prop changes" pattern) rather than
  // in an effect that would cascade another render pass.
  if (!active && concealed) {
    setConcealed(false);
  }

  useEffect(() => {
    if (!active) return;

    const hide = () => setConcealed(true);
    const show = () => setConcealed(false);

    // Most snipping tools and every app switcher take focus from the page
    // before capturing; hiding on blur blanks exactly those captures.
    const onBlur = () => hide();
    const onFocus = () => show();
    const onVisibility = () => (document.hidden ? hide() : show());
    const onBeforePrint = () => hide();
    const onAfterPrint = () => show();

    const clobberClipboard = () => {
      // Best effort and allowed to fail silently: some browsers require
      // clipboard-write permission or a user gesture, and that is fine — the
      // media is already concealed by the time this runs.
      try {
        void navigator.clipboard?.writeText(" ").catch(() => {});
      } catch {
        /* clipboard unavailable */
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.key === "PrintScreen") {
        hide();
        clobberClipboard();
        return;
      }
      // Printing or saving the page must not capture protected bytes.
      if ((e.ctrlKey || e.metaKey) && (key === "p" || key === "s")) {
        e.preventDefault();
        hide();
      }
    };
    // Windows performs the clipboard copy on keyUP of PrintScreen.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "PrintScreen") {
        hide();
        clobberClipboard();
      }
    };

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeprint", onBeforePrint);
    window.addEventListener("afterprint", onAfterPrint);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeprint", onBeforePrint);
      window.removeEventListener("afterprint", onAfterPrint);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [active]);

  return concealed;
}
