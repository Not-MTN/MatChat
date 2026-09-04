"use client";
import React, { useEffect } from "react";

/**
 * Centered modal with a dimmed backdrop. Renders only when `open`. Locks body
 * scroll while open and closes on Escape or backdrop click.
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
      className="fade-in fixed inset-0 z-50 flex flex-col overflow-y-auto bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      {/* `m-auto` centers the dialog yet lets it scroll fully when taller than the
          viewport (items-center in an overflow container would clip the top). */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`modal-in relative m-auto w-full ${width} rounded-2xl border border-line bg-panel shadow-[0_24px_60px_-12px_rgba(0,0,0,0.6)]`}
        role="dialog"
        aria-modal="true"
      >
        {children}
      </div>
    </div>
  );
}
