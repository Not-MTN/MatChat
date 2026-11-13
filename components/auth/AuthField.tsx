"use client";
import { useT as useUiText } from "@/lib/i18n";
import React, { useId, useState } from "react";
import { Field, inputClass } from "@/components/ui/Field";

/*
 * Form fields for the sign-in / sign-up screens.
 *
 * This was a five-line `Field` copy-pasted identically into the login page and
 * the register page, and both copies had the same two defects. Extracting it is
 * the same argument as putting the back-button hook in <Modal>: one place to be
 * right, and the next screen gets it for free.
 *
 * ── What was wrong, and why it is not a matter of taste ────────────────────
 * The label was a <span>. It LOOKED like a label and read like one, but a span
 * carries no relationship to the input, so:
 *
 *   • a screen reader focusing the box announces "edit text" and never says
 *     "Email" — the field has no name;
 *   • tapping the word "Email" does nothing, where a real label moves focus.
 *     On a phone that is the difference between a comfortable target and a
 *     40-pixel one.
 *
 * A <label htmlFor> plus a matching id fixes both at once. The id is generated
 * with useId rather than hardcoded so two forms on a page cannot collide.
 *
 * The children-as-a-function shape exists so the id cannot drift: the field
 * mints it and hands it to whoever renders the control, so there is no string
 * typed twice that can fall out of step.
 */
export function AuthField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => React.ReactNode;
}) {
  const id = useId();
  return <Field label={label} htmlFor={id}>{children(id)}</Field>;
}

/**
 * A password box with a show/hide toggle.
 *
 * Worth having on a sign-in screen specifically: "wrong password" is the most
 * common failure there, and with the field masked the person cannot tell
 * whether they mistyped, have the wrong password, or have Caps Lock on. Letting
 * them look costs one tap.
 *
 * The toggle is `type="button"` — inside a <form>, a plain button defaults to
 * submit, and the alternative to this attribute is a form that submits when you
 * only meant to peek at your password.
 */
export function AuthPasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  placeholder,
  minLength,
  error,
  onInvalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  placeholder?: string;
  /** Sign-up enforces a minimum length; sign-in must not. */
  minLength?: number;
  error?: string;
  onInvalid?: (message: string) => void;
}) {
  const localizedUi = useUiText();
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        minLength={minLength}
        aria-invalid={!!error || undefined}
        aria-describedby={`${id}-error`}
        onInvalid={(event) => onInvalid?.(event.currentTarget.validationMessage)}
        required
        className={`${inputClass} pe-11`}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? localizedUi("Hide password") : localizedUi("Show password")}
        aria-pressed={shown}
        className="absolute end-1.5 top-2 rounded-lg p-2 text-mist transition-colors hover:bg-hover-2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {shown ? <EyeOffGlyph /> : <EyeGlyph />}
      </button>
      <p id={`${id}-error`} aria-live="polite" className="min-h-4 text-xs text-danger">{error}</p>
    </div>
  );
}

function EyeGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

function EyeOffGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M9.9 5.7A9.9 9.9 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.3 4.1M6.3 7.9A17 17 0 0 0 2 12s3.6 6.5 10 6.5a9.8 9.8 0 0 0 3.7-.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.9 9.9a2.6 2.6 0 0 0 3.7 3.7M3 3l18 18" strokeLinecap="round" />
    </svg>
  );
}
