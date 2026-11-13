"use client";

import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { use, useEffect, useState } from "react";
import Link from "next/link";
import { describeAuthError, signIn } from "@/lib/auth-client";
import { leaveAfterAuthChange } from "@/lib/auth-boundary";
import { safeRedirectTarget } from "@/lib/safe-redirect";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthField, AuthPasswordInput } from "@/components/auth/AuthField";
import { inputClass } from "@/components/ui/Field";

// Build-time opt-in (npm run dev:demo), OR the server's own answer: with no
// DATABASE_URL the app now auto-boots the seeded in-memory database in
// development, so the demo account must be offered even when the env var was
// not set at build time.
const DEMO_ENV = process.env.NEXT_PUBLIC_MATCHAT_DEMO === "1";

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    redirect?: string | string[];
    reset?: string | string[];
    stale?: string | string[];
  }>;
}) {
  const localizedUi = useUiText();
  const params = use(searchParams);
  // Where proxy.ts sent us from, and the one flag that page can set legitimately.
  const target = safeRedirectTarget(params.redirect);
  const justReset = params.reset === "1";
  // Set by app/(app)/layout.tsx when a session cookie turned out to be dead —
  // the cookie has been cleared by then, and this says why the form is here.
  const sessionExpired = params.stale === "1";

  const [demo] = useDemoMode();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [loading, setLoading] = useState(false);

  /**
   * Signed in: load the app as a NEW document rather than navigating inside
   * this one. This tab may have just been used by another account, and an
   * in-page navigation would paint their cached chats for whoever signed in
   * (lib/auth-boundary.ts). The form is left disabled on purpose — the page is
   * on its way out, and a second submit would only race the first.
   */
  const enterApp = () => leaveAfterAuthChange(target ?? "/");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const result = await signIn.email({ email, password });
      if (!result.error) {
        // Login history is recorded server-side at the auth route, so a
        // sign-in is logged even when it does not come from this page.
        enterApp();
        return;
      }
      // Names the cause when the server sent one it understands (a rejected
      // origin, a missing database, a limiter outage) — see describeAuthError.
      setError(describeAuthError(result.error, "Login failed"));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "An error occurred");
    }
    setLoading(false);
  };

  /**
   * Sign in with a passkey (WebAuthn). The ceremony itself lives in the
   * @better-auth/passkey client; success is exactly one thing — the session
   * cookie exists — so it ends in the same redirect the email path takes.
   */
  const handlePasskey = async () => {
    setError("");
    setLoading(true);
    try {
      const result = await signIn.passkey();
      if (!result.error) {
        enterApp();
        return;
      }
      setError(describeAuthError(result.error, "Passkey sign-in failed"));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Passkey sign-in failed");
    }
    setLoading(false);
  };

  // Conditional UI: when the browser supports passkey autofill, ask for the
  // challenge once so the platform can offer the account's passkeys right in
  // the form. Errors are the normal "the user did not pick one" path and are
  // deliberately silent; an explicit button below covers the visible flow.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const pc = window.PublicKeyCredential as
        | (typeof PublicKeyCredential & { isConditionalMediationAvailable?: () => boolean | Promise<boolean> })
        | undefined;
      if (!pc?.isConditionalMediationAvailable) return;
      const available = await Promise.resolve(pc.isConditionalMediationAvailable());
      if (!available || cancelled) return;
      void signIn.passkey({ autoFill: true }).then((result) => {
        if (!cancelled && !result.error) leaveAfterAuthChange(target ?? "/");
      }).catch(() => {
        // Aborted or unavailable — the email path is still right there.
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [target]);

  return (
    <AuthShell showDemo={demo}>
      <h2 className="text-xl font-bold text-ink"><PersianText text={"Welcome back"} /></h2>
      <p className="mt-0.5 text-sm text-mist"><PersianText text={"Sign in to keep the conversation going."} /></p>

      {/*
        method="post" is for the seconds BEFORE this page hydrates. A form with
        no method submits as GET, so somebody who types fast and presses Enter
        on a slow connection sent their password to /login?email=…&password=… —
        into the address bar, the browser history and the server's access log.
        handleSubmit prevents the native submit once React is attached; until
        then a POST simply renders this page again and nothing is leaked.
      */}
      <form method="post" onSubmit={handleSubmit} aria-busy={loading} className="mt-6 space-y-4">
        <div className="min-h-10" aria-live="polite">
          {error && <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-danger">{error}</div>}
        </div>
        {justReset && !error && (
          <div role="status" className="rounded-xl border border-accent/25 bg-accent/10 px-3 py-2.5 text-sm text-ink">
            <PersianText text={"Password changed. Sign in with the new one — every other device was signed out."} />
          </div>
        )}
        {sessionExpired && !justReset && !error && (
          <div role="status" className="rounded-xl border border-accent/25 bg-accent/10 px-3 py-2.5 text-sm text-ink">
            <PersianText text={"Your session has ended — sign in again and you will land where you left off."} />
          </div>
        )}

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
              // `webauthn` last enables the browser's passkey autofill
              // (conditional UI) on this field — see the effect above.
              autoComplete="email webauthn"
              className={inputClass}
              placeholder="you@example.com"
            />
            <p id={`${id}-error`} aria-live="polite" className="min-h-4 text-xs text-danger">{emailError}</p>
            </>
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
              autoComplete="current-password"
              placeholder="••••••••"
            />
          )}
        </AuthField>

        {demo && (
          <button
            type="button"
            onClick={() => {
              setEmail("demo@matchat.app");
              setPassword("demo1234");
            }}
            className="w-full rounded-xl bg-panel-2 py-2.5 text-center text-sm font-medium text-accent transition-colors hover:bg-elev"
          >
            <PersianText text={"Fill in the demo account"} />
          </button>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white glow-accent-lg transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
        >
          {loading ? localizedUi("Signing in…") : "Sign in"}
        </button>

        <button
          type="button"
          onClick={handlePasskey}
          disabled={loading}
          className="w-full rounded-xl border border-line bg-panel-2 py-3 text-[15px] font-semibold text-ink transition-colors hover:bg-elev disabled:opacity-60"
        >
          <PersianText text={"Use a passkey"} />
        </button>
      </form>

      <div className="mt-5 text-center">
        <Link href="/forgot-password" className="text-sm font-semibold text-accent hover:underline">
          <PersianText text={"Forgot your password?"} />
        </Link>
      </div>

      <p className="mt-6 text-center text-sm text-mist">
        <PersianText text={"Don't have an account?"} />{" "}
        <Link href="/register" className="font-semibold text-accent hover:underline">
          <PersianText text={"Create one"} />
        </Link>
      </p>
    </AuthShell>
  );
}

/**
 * True when the server is answering from the seeded demo database.
 *
 * /api/health is public and cheap; when no DATABASE_URL is configured the dev
 * fallback boots the demo DB, and its answer (checks.DATABASE_URL === "demo")
 * is the source of truth — it also knows when the boot failed.
 */
function useDemoMode(): [boolean] {
  const [demo, setDemo] = React.useState(DEMO_ENV);
  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { checks?: { DATABASE_URL?: string } } | null) => {
        if (!cancelled && json?.checks?.DATABASE_URL === "demo") setDemo(true);
      })
      .catch(() => {
        /* not a demo build; keep the normal form */
      });
    return () => {
      cancelled = true;
    };
  }, [demo]);
  return [demo];
}
