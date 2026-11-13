"use client";
import React, { useEffect, useRef } from "react";

/**
 * A bottom sheet — the phone-shaped sibling of <Modal>.
 *
 * `Modal` centres a dialog; half of this app's surfaces are not dialogs, they
 * are things you pull up from the bottom with a thumb (attach menu, share,
 * chat actions, queue). Those each grew their own absolutely-positioned
 * container with its own backdrop opacity, its own entrance and — in a couple
 * of places — no backdrop at all, so tapping outside did nothing.
 *
 * The contract here is the same as `Modal`'s, which is the point: focus moves
 * in, Escape and backdrop close, focus returns to the trigger, and the sheet is
 * a named dialog so a screen reader announces what opened.
 *
 * It is deliberately NOT a drag-to-dismiss gesture yet: a sheet that can be
 * half-open is another state to design, and the close affordance is already
 * unambiguous.
 */
export function Sheet({
  open,
  onClose,
  children,
  label,
  /** Suppress the grab handle when the sheet starts with its own header. */
  handle = true,
  maxWidth = "lg",
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  label: string;
  handle?: boolean;
  maxWidth?: "sm" | "md" | "lg";
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  const width = maxWidth === "sm" ? "max-w-sm" : maxWidth === "md" ? "max-w-md" : "max-w-lg";

  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label={label}
        tabIndex={-1}
        onClick={onClose}
        className="fade-in absolute inset-0 cursor-default bg-[var(--mc-backdrop)]"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`sheet-in relative w-full ${width} max-h-[85vh] overflow-y-auto rounded-t-[20px] border border-line bg-pop pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-modal focus:outline-none sm:rounded-[20px]`}
      >
        {handle ? (
          <span
            aria-hidden="true"
            className="mx-auto mb-1 mt-2 block h-1 w-9 rounded-full bg-line-strong"
          />
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** The header every sheet uses: title, optional subtitle, close. */
export function SheetHeader({
  title,
  subtitle,
  onClose,
}: {
  title: string;
  subtitle?: string;
  onClose?: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 px-4 pb-2 pt-3">
      <div className="min-w-0">
        <h2 className="truncate text-[15px] font-bold text-ink">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-[12px] text-fog">{subtitle}</p> : null}
      </div>
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="-me-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
