"use client";
import React, { useEffect } from "react";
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
 */
export function Modal({
  open,
  onClose,
  children,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  // Must be called unconditionally, above the `if (!open) return null` below —
  // the hook manages its own open/closed transitions.
  useOverlayBack(open, onClose);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const width = size === "sm" ? "max-w-sm" : size === "lg" ? "max-w-2xl" : "max-w-md";

  return (
    <div
      className="mc-backdrop fade-in fixed inset-0 z-50 flex flex-col overflow-y-auto p-4 backdrop-blur-[3px]"
      onClick={onClose}
      role="presentation"
    >
      {/* `m-auto` centers the dialog yet lets it scroll fully when taller than the
          viewport (items-center in an overflow container would clip the top). */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`modal-in relative m-auto w-full ${width} rounded-2xl border border-line/60 bg-panel/95 shadow-modal backdrop-blur-xl`}
        role="dialog"
        aria-modal="true"
      >
        {children}
      </div>
    </div>
  );
}
