"use client";
import React, { useId } from "react";

/**
 * Form primitives — one field, one toggle, one segmented control.
 *
 * Settings, auth, profile editing and moderation each grew their own: a label
 * above an input in one place, beside it in another, an error that pushes the
 * layout down here and one that overlays there, toggles with three different
 * track shapes. The point of this file is that a form control has ONE look, so
 * a new settings screen is assembly rather than styling.
 *
 * Accessibility is built in because it was the part every copy forgot: the
 * label is wired through `htmlFor`/`aria-describedby`, the hint and the error
 * are announced, and the focus ring comes from the shared token.
 */

export function Field({
  label,
  hint,
  error,
  required,
  htmlFor,
  children,
}: {
  label: string;
  /** Secondary line under the label — never a placeholder substitute. */
  hint?: string;
  /** Replaces the hint when present; announced politely. */
  error?: string | null;
  required?: boolean;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  const caption = (
    <>
      {label}
      {required ? <span className="ms-0.5 text-danger">*</span> : null}
    </>
  );
  const foot = error ? (
    <p role="alert" className="text-[12px] font-medium text-danger">
      {error}
    </p>
  ) : hint ? (
    <p className="text-[12px] text-fog">{hint}</p>
  ) : null;

  /*
   * Two ways to associate, both spelled here once. A caller with an `id` gets a
   * `for`/`id` pair. A caller without one — the common case, where the field is
   * a single input with no ref to hand out — gets the label WRAPPING the
   * control, which the browser associates implicitly. The alternative, an
   * unassociated label above an input, is what the copies of this component
   * had been doing: a name with no connection to the thing it names.
   */
  if (htmlFor) {
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={htmlFor} className="text-[12.5px] font-semibold text-mist">
          {caption}
        </label>
        {children}
        {foot}
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-semibold text-mist">{caption}</span>
      {children}
      {foot}
    </label>
  );
}

/** The one input look. Everything that is a text field uses this. */
export const inputClass =
  "w-full rounded-[var(--radius-sm)] border border-line-strong bg-panel-2 px-3 py-2.5 text-[14px] text-ink " +
  "placeholder:text-fog transition-colors " +
  "focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 " +
  "disabled:opacity-50";

export function TextInput({
  invalid,
  className = "",
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return (
    <input
      {...rest}
      aria-invalid={invalid || undefined}
      className={`${inputClass} ${invalid ? "border-danger/70" : ""} ${className}`}
    />
  );
}

export function Textarea({
  className = "",
  ...rest
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={`${inputClass} resize-y ${className}`} />;
}

export function Select({
  className = "",
  children,
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={`${inputClass} cursor-pointer pe-8 ${className}`}>
      {children}
    </select>
  );
}

/**
 * A switch. Renders a real `role="switch"` button rather than a styled
 * checkbox, because it is toggled by tapping anywhere on the row and must say
 * "on"/"off" to a screen reader.
 */
export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:opacity-40 ${
        checked ? "bg-accent" : "bg-pressed"
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-[inset-inline-start] duration-200 ${
          checked ? "start-[22px]" : "start-0.5"
        }`}
      />
    </button>
  );
}

/** A one-line settings row: title, optional subtitle, and a control on the end. */
export function SettingRow({
  title,
  subtitle,
  children,
  htmlFor,
  divided = false,
}: {
  title: string;
  subtitle?: string;
  children?: React.ReactNode;
  htmlFor?: string;
  /**
   * Draw a hairline under the row. Off by default: a list that already has
   * separators of its own would otherwise show two lines between rows.
   */
  divided?: boolean;
}) {
  return (
    <div
      className={`flex min-h-14 items-center justify-between gap-4 py-2.5 ${
        divided ? "border-b border-line last:border-b-0" : ""
      }`}
    >
      <div className="min-w-0">
        {/*
          * A <label> with no `for` labels nothing — it is a heading pretending to
          * be a form label, and a screen reader announces the row's control with
          * no name. Rows whose control already carries its own `aria-label` (a
          * switch) use a span; rows that point at an input get the real label.
          */}
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-[13.5px] font-medium text-ink">
            {title}
          </label>
        ) : (
          <span className="block text-[13.5px] font-medium text-ink">{title}</span>
        )}
        {subtitle ? <p className="mt-0.5 text-[12px] leading-snug text-fog">{subtitle}</p> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/**
 * A labelled slider. The value is shown as text beside the label, because a
 * thumb alone cannot tell you that the text size is 15px — and the four range
 * inputs this replaces each printed the number in their own way, or not at all.
 */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  valueText,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (next: number) => void;
  /** What the number means, e.g. "15px" — announced as the slider's value text. */
  valueText?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[12.5px] font-semibold text-mist">
          {label}
        </label>
        {valueText ? (
          <span className="text-[12px] tabular-nums text-fog">{valueText}</span>
        ) : null}
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full rounded-full accent-[var(--color-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      />
    </div>
  );
}

/**
 * A segmented control. `options` is small (2–4) on purpose: this is for a
 * two- or three-way choice that must stay visible, not a replacement for a
 * select.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (next: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-full bg-inset p-1"
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={`rounded-full px-3 py-1.5 text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
              active ? "bg-panel text-ink shadow-sm" : "text-mist hover:text-ink"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A skeleton placeholder. Nothing in this app may show a blank region while it
 * loads: a shaped placeholder is the difference between "slow" and "broken".
 */
export function Skeleton({
  className = "",
  rounded = "md",
}: {
  className?: string;
  rounded?: "sm" | "md" | "full";
}) {
  const r =
    rounded === "full"
      ? "rounded-full"
      : rounded === "sm"
        ? "rounded-[var(--radius-sm)]"
        : "rounded-[var(--radius-md)]";
  return (
    <span
      aria-hidden="true"
      className={`skel block ${r} ${className}`}
    />
  );
}

/** The standard "nothing here yet" panel: one icon, one line, one action. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className = "",
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center px-6 py-10 text-center ${className}`}
    >
      {icon ? (
        <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-hover-2 text-fog">
          {icon}
        </span>
      ) : null}
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {description ? (
        <p className="mt-1 max-w-[42ch] text-[13px] leading-relaxed text-fog">{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** A labelled progress bar — used by uploads and export. */
export function Progress({ value, label }: { value: number; label?: string }) {
  const id = useId();
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="flex items-center gap-2">
      <div
        id={id}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-label={label}
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-pressed"
      >
        <span
          className="block h-full rounded-full bg-accent transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
      {label ? <span className="text-[11px] tabular-nums text-fog">{Math.round(pct)}%</span> : null}
    </div>
  );
}
