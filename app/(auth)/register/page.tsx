"use client";

import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import Link from "next/link";
import { describeAuthError, signUp } from "@/lib/auth-client";
import { leaveAfterAuthChange } from "@/lib/auth-boundary";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthField, AuthPasswordInput } from "@/components/auth/AuthField";
import { inputClass } from "@/components/ui/Field";
import { USERNAME_MAX, USERNAME_MIN, normalizeUsername, usernameProblem } from "@/lib/username-rules";

/**
 * The shell CSP mints a fresh nonce per request (proxy.ts → lib/csp.ts), and
 * nonces only exist while a page is dynamically rendered. A statically
 * prerendered page would ship scripts without the nonce its own CSP header
 * forbids, so it would never hydrate. This page takes no dynamic input, which
 * is exactly why it must say so explicitly.
 */
export const dynamic = "force-dynamic";

export default function RegisterPage() {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [usernameError, setUsernameError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setUsernameError("");
    setLoading(true);

    // The same rule the server applies (lib/signup-precheck.ts), asked here
    // first so a too-short handle is a sentence next to the field and not a
    // round trip.
    const handle = normalizeUsername(username);
    const problem = usernameProblem(handle);
    if (problem) {
      setUsernameError(problem);
      setLoading(false);
      return;
    }

    try {
      // username & bio are registered via Better Auth additionalFields. Spread
      // them so TypeScript's excess-property check doesn't reject the custom keys.
      const result = await signUp.email({
        email,
        password,
        name: displayName.trim() || handle,
        ...{
          username: handle,
          bio: bio.trim(),
        },
      });

      if (!result.error) {
        // Login history is recorded server-side at the auth route, so a
        // sign-in is logged even when it does not come from this page.
        //
        // A new document, not an in-page navigation — the same rule as the
        // login screen (lib/auth-boundary.ts). "Add account" arrives here
        // straight from another account's session, so this is the path where
        // it matters most. The form stays disabled: the page is leaving.
        leaveAfterAuthChange("/onboarding");
        return;
      }
      // Same as the login screen: a deployment problem (rejected origin, no
      // database) is named rather than folded into "Registration failed".
      setError(describeAuthError(result.error, "Registration failed"));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "An error occurred");
    }
    setLoading(false);
  };

  return (
    <AuthShell>
      <h2 className="text-xl font-bold text-ink"><PersianText text={"Create your account"} /></h2>
      <p className="mt-0.5 text-sm text-mist"><PersianText text={"Just a few details to get you chatting."} /></p>

      {/* method="post": a submit before hydration must not put the password in the URL — see the login page. */}
      <form method="post" onSubmit={handleSubmit} aria-busy={loading} className="mt-6 space-y-4">
        <div className="min-h-10" aria-live="polite">
          {error && <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-danger">{error}</div>}
        </div>

        <AuthField label="Display name">
          {(id) => (
            <input
              id={id}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className={inputClass}
              placeholder={translateStaticLabel("e.g. Ada Lovelace")}
            />
          )}
        </AuthField>

        <AuthField label="Username">
          {(id) => (
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-mist">@</span>
              <input
                id={id}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value.replace(/[^a-zA-Z0-9_.]/g, "").toLowerCase().slice(0, USERNAME_MAX));
                  setUsernameError("");
                }}
                onInvalid={(e) => setUsernameError(e.currentTarget.validationMessage)}
                required
                minLength={USERNAME_MIN}
                maxLength={USERNAME_MAX}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby={`${id}-hint`}
                aria-invalid={!!usernameError || undefined}
                className={`${inputClass} ps-7`}
                placeholder="yourname"
              />
              <p id={`${id}-hint`} aria-live="polite" className={`mt-1 min-h-8 text-xs ${usernameError ? "text-danger" : "text-mist"}`}>
                {usernameError || <>{USERNAME_MIN}–{USERNAME_MAX} <PersianText text={"characters: letters, numbers, dots or underscores."} /></>}
              </p>
            </div>
          )}
        </AuthField>

        <AuthField label="Email">
          {(id) => (
            <>
            <input
              id={id}
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setEmailError(""); }}
              onInvalid={(e) => setEmailError(e.currentTarget.validationMessage)}
              aria-invalid={!!emailError || undefined}
              aria-describedby={`${id}-error`}
              required
              autoComplete="email"
              className={inputClass}
              placeholder="you@example.com"
            />
            <p id={`${id}-error`} aria-live="polite" className="min-h-4 text-xs text-danger">{emailError}</p>
            </>
          )}
        </AuthField>

        <AuthField label="Bio (optional)">
          {(id) => (
            <textarea
              id={id}
              value={bio}
              onChange={(e) => setBio(e.target.value.slice(0, 200))}
              rows={2}
              className={`${inputClass} resize-none`}
              placeholder={translateStaticLabel("A little about yourself…")}
            />
          )}
        </AuthField>

        <AuthField label="Password">
          {(id) => (
            <AuthPasswordInput
              id={id}
              value={password}
              onChange={(value) => { setPassword(value); setPasswordError(""); }}
              error={passwordError}
              onInvalid={setPasswordError}
              autoComplete="new-password"
              placeholder="8+ characters"
              minLength={8}
            />
          )}
        </AuthField>

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white glow-accent-lg transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
        >
          {loading ? localizedUi("Creating account…") : localizedUi("Get Started")}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-mist">
        <PersianText text={"Already have an account?"} />{" "}
        <Link href="/login" className="font-semibold text-accent hover:underline">
          <PersianText text={"Sign in"} />
        </Link>
      </p>
    </AuthShell>
  );
}


