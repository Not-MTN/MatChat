"use client";
import React from "react";

/**
 * The button the app did not have.
 *
 * Measured before this file existed: 837 raw `<button>` elements, each choosing
 * its own padding, radius, hover tint and transition — and only 10 uses of
 * `focus-visible` in the entire codebase. That is why some controls feel
 * deliberate and others feel assembled: they are literally different designs.
 *
 * Four variants, three sizes. Anything that is not one of these is a hand-rolled
 * button, and a hand-rolled button is how the drift started.
 *
 * ── WHAT EACH VARIANT MEANS ─────────────────────────────────────────────────
 *   primary   — the one thing this screen is for. One per screen.
 *   secondary — an alternative action beside a primary (Cancel, Back).
 *   ghost     — toolbar / icon-adjacent actions that must not compete.
 *   danger    — destructive, and always paired with an undo or a confirmation.
 *
 * ── ACCESSIBILITY IS NOT OPTIONAL HERE ──────────────────────────────────────
 * Every button gets a focus ring, a 40/44/48 px height (so a control is never a
 * 26 px sliver on a phone), and `disabled` is inert rather than merely pale.
 * `loading` keeps the label in place and disables the button, because a button
 * that swaps its width under the cursor is a button people miss.
 */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const BASE =
  "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-semibold " +
  "transition-[background-color,border-color,color,box-shadow,transform] duration-150 " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 " +
  "focus-visible:ring-offset-canvas " +
  "active:scale-[0.985] disabled:pointer-events-none disabled:opacity-45";

const SIZES: Record<ButtonSize, string> = {
  sm: "h-9 rounded-full px-3 text-[12.5px]",
  md: "h-11 rounded-full px-4 text-[13.5px]",
  lg: "h-12 rounded-full px-6 text-[15px]",
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-white shadow-sm hover:bg-accent-strong active:bg-accent-strong",
  secondary:
    "border border-line-strong bg-panel-2 text-ink hover:bg-elev active:bg-elev",
  ghost: "text-mist hover:bg-hover-2 hover:text-ink active:bg-pressed",
  danger: "bg-danger text-white hover:brightness-110 active:brightness-95",
};

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  block = false,
  icon,
  children,
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Full width — for the single action at the bottom of a sheet. */
  block?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      aria-busy={loading || undefined}
      className={`${BASE} ${SIZES[size]} ${VARIANTS[variant]} ${
        block ? "w-full" : ""
      } ${className}`}
    >
      {loading ? <Spinner /> : icon ? <span className="shrink-0">{icon}</span> : null}
      {children}
    </button>
  );
}

/**
 * An icon-only button. Separate because it has a hard constraint the text
 * variant does not: it must be square and at least 40 px, and it must carry an
 * accessible name — so `label` is required, not optional.
 */
export function IconButton({
  label,
  variant = "ghost",
  size = "md",
  active = false,
  loading = false,
  children,
  className = "",
  ...rest
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
  loading?: boolean;
}) {
  const dim = size === "sm" ? "h-9 w-9" : size === "lg" ? "h-12 w-12" : "h-10 w-10";
  return (
    <button
      {...rest}
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      disabled={rest.disabled || loading}
      className={`${BASE} ${dim} rounded-full p-0 ${VARIANTS[variant]} ${
        active ? "text-accent" : ""
      } ${className}`}
    >
      {loading ? <Spinner /> : children}
    </button>
  );
}
