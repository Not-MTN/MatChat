"use client";
import { useEffect } from "react";

/**
 * Focus behaviour for overlays that are not components/ui/Modal (the big
 * player sheet, the queue/playlist sheets, the share sheet, the story viewer).
 * The keyboard contract is the same one Modal documents:
 *
 *   - opening moves focus into the dialog, so the next Tab lands inside it and
 *     screen readers announce the dialog instead of leaving the user at the
 *     top of the document;
 *   - closing returns focus to whatever had it — the trigger button, usually —
 *     so the keyboard user is never stranded.
 *
 * Restoring onto a trigger that has since unmounted is a no-op, which is the
 * right behaviour when opening the overlay replaced the trigger's context.
 */
export function useDialogFocus(open: boolean, dialog: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = dialog.current;
    if (el) {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
      el.focus();
    }
    return () => {
      previouslyFocused?.focus?.();
    };
  }, [open, dialog]);
}
