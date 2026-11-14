"use client";
import React from "react";

/** Rounded, ghost icon button used in headers and toolbars. */
export function IconButton({
  children,
  onClick,
  label,
  className = "",
  disabled,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-11 w-11 items-center justify-center rounded-xl text-mist transition-colors hover:bg-hover-2 hover:text-ink hover:shadow-sm active:scale-95 disabled:pointer-events-none disabled:opacity-40 ${className}`}
    >
      {children}
    </button>
  );
}
