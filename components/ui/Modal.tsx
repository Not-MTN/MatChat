"use client";
import React, { useEffect, useRef } from "react";
import { useOverlayBack } from "@/components/use-back-navigation";

/**
 * Centered modal with a dimmed backdrop. Renders only when `open`. Locks body
 * scroll while open and closes on Escape or backdrop click.
 *
 * Also claims one history entry while open, so the system back button closes
 * the modal instead of leaving the app. That belongs HERE rather than at each
 * of the sixteen call sites: every one of them had the same bug, a seventeenth
 * would be born with it, and "remember to call the hook" is not a rule anybody
 * follows twice. Anything rendering a <Modal> now gets it for free.
 *
 * ── KEYBOARD CONTRACT ────────────────────────────────────────────────────────
 * A dialog is a room of its own: opening it moves focus inside (onto the
 * dialog, which screen readers announce), Tab cycles within it and never
 * escapes into the page behind, and closing returns focus to whatever had it
 * when the dialog opened — the trigger button, usually, which is where the
 * keyboard user "was". Without the trap, Tab walks straight out the bottom of
 * the dialog into the chat behind it; without the restore, a closed dialog
 * strands the user at the top of the document.
 *
 * ── NAME ─────────────────────────────────────────────────────────────────────
 * A nameless dialog is announced as "dialog" with no idea what it is. `label`
 * names it explicitly; callers that don't pass one get the first heading
 * inside wired up as `aria-labelledby` — every one of these modals renders a
 * title as its first child, so the dialog announces with the same words the
 * sighted user reads.
 */
export function Modal({
  open,
  onClose,
  children,
  size = "md",
  label,
  abovePlayer = false,
  aboveCalls = false,
  fullscreen = false,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /** Accessible name. Falls back to the first heading inside the dialog. */
  label?: string;
  /** Used by sheets launched above the full-screen music player. */
  abovePlayer?: boolean;
  /** A pre-join dialog opened from the incoming-call screen. */
  aboveCalls?: boolean;
  fullscreen?: boolean;
}) {
  // Must be called unconditionally, above the `if (!open) return null` below —
  // the hook manages its own open/closed transitions.
  useOverlayBack(open, onClose);

  const dialogRef = useRef<HTMLDivElement>(null);
  // The close callback is read through a ref so the open/close effect below
  // does not re-run (and re-trap, and prematurely restore focus) just because
  // a parent passed an inline arrow that is a new identity every render. The
  // ref is written in an effect, not during render — react-hooks/refs treats a
  // render-time ref write as a bug, and it is right: the value is not for
  // rendering.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Accessible name: explicit label, or the first heading inside.
    if (dialog && !label) {
      const heading = dialog.querySelector("h1, h2, h3");
      if (heading) {
        if (!heading.id) heading.id = `matchat-dialog-title-${Math.random().toString(36).slice(2, 10)}`;
        dialog.setAttribute("aria-labelledby", heading.id);
      }
    }

    // Move focus into the dialog; with the dialog itself focused, the next Tab
    // lands on the first control inside, not on whatever follows the page.
    dialog?.focus();

    const FOCUSABLE =
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      // Focus wandered outside (programmatic focus, screen-reader browse mode):
      // pull it back in rather than letting Tab continue through the page.
      if (!dialog.contains(active)) {
        e.preventDefault();
        first.focus();
        return;
      }
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || active === dialog)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      // Give focus back to what had it when the dialog opened.
      previouslyFocused?.focus?.();
    };
  }, [open, label]);

  if (!open) return null;

  const width =
    size === "sm"
      ? "max-w-sm"
      : size === "lg"
        ? "max-w-2xl"
        : size === "xl"
          ? "max-w-4xl"
          : "max-w-md";

  return (
    <div
      className={`mc-backdrop fade-in fixed inset-0 ${aboveCalls ? "z-[100]" : abovePlayer ? "z-[70]" : "z-50"} flex flex-col overflow-y-auto ${fullscreen ? "p-0 bg-black" : "p-4 backdrop-blur-[3px]"}`}
      onClick={onClose}
      onKeyDown={(e) => {
        // Keyboard parity for the click-outside-to-close affordance — only
        // when the key lands on the backdrop itself; keys inside the dialog
        // belong to the dialog (and Esc is handled there too).
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClose();
        }
      }}
      role="presentation"
    >
      {/* `m-auto` centers the dialog yet lets it scroll fully when taller than the
          viewport (items-center in an overflow container would clip the top). */}
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Stop dialog-internal keys from reaching the page's shortcuts
          // (Escape here must not also close the chat behind the dialog).
          e.stopPropagation();
          // …and Esc is handled here too: with focus inside the dialog, this
          // component is the only place that sees the key — the window
          // listener below covers the case where the backdrop itself has
          // focus. Both paths call the same close.
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        className={`modal-in relative m-auto w-full ${fullscreen ? "max-w-none min-h-[100dvh] bg-black" : `${width} rounded-2xl border border-line/60 bg-panel/95 shadow-modal backdrop-blur-sm`}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}
