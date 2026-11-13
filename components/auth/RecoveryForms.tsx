"use client";

import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { Field, inputClass } from "@/components/ui/Field";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  requestPasswordReset,
  requestBotPasswordReset,
  resetPasswordWithToken,
  verifyEmailToken,
  type AuthFlowResult,
} from "@/lib/auth-client";
import { readChangeEmailToken } from "@/lib/email-change-token";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/validation";

/**
 * The recovery screens: forgot password, reset password, verify email.
 *
 * They live in one module because they are the same three-state shell (idle →
 * busy → done/failed) around three different calls, and because the rules that
 * matter most here are rules all three must agree on:
 *
 *   • **Never claim a mail was sent when it was not.** The forgot-password
 *     submit (POST /api/auth/request-password-reset) reports a real failure
 *     whenever no email left the building — address unknown or mail service
 *     down alike — and that failure uses ONE neutral wording for both causes,
 *     so the endpoint still never confirms whether an address is registered.
 *     The old uniform "check your email" 200 made "nothing was sent" invisible
 *     (an account whose email was changed without the database following is
 *     exactly how that shows up: the address is not registered, the form says
 *     it sent, and no mail ever arrives).
 *   • **Every state is visible.** No spinner that can spin forever, no error
 *     that only lands in a console. `state` is one of a small union, and the
 *     UI renders each member of it.
 *   • **A token is spent, not cached.** The reset page keeps the token in
 *     component state only and clears it on success, so a back button cannot
 *     re-submit a used token into a confusing error.
 *
 * The reset page reads `?token=` — that link is produced by Better Auth and
 * handled by our /reset-password route, which is why nothing here accepts a
 * token from anywhere else.
 */

type Phase = "idle" | "busy" | "sent" | "done" | "failed";

export function FormMessage({ phase, message }: { phase: Phase; message: string }) {
  if (phase === "idle" || phase === "busy" || !message) return null;
  const bad = phase === "failed";
  return (
    <div
      role={bad ? "alert" : "status"}
      aria-live="polite"
      className={`rounded-xl border px-3 py-2.5 text-sm ${
        bad ? "border-danger/30 bg-danger/10 text-danger" : "border-accent/25 bg-accent/10 text-ink"
      }`}
    >
      {message}
    </div>
  );
}

function SubmitButton({ phase, label, busy }: { phase: Phase; label: string; busy: string }) {
  return (
    <button
      type="submit"
      disabled={phase === "busy"}
      className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white glow-accent-lg transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
    >
      {phase === "busy" ? busy : label}
    </button>
  );
}

/** Runs one call and maps its result onto the shared phase state. */
function useFlow() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState("");

  const run = React.useCallback(
    async (fn: () => Promise<AuthFlowResult>, onDone?: (r: AuthFlowResult) => void) => {
      setPhase("busy");
      setMessage("");
      let result: AuthFlowResult;
      try {
        result = await fn();
      } catch (err) {
        result = {
          ok: false,
          error: err instanceof Error ? err.message : "Network problem — check your connection and try again.",
        };
      }
      if (result.ok) {
        onDone?.(result);
        return result;
      }
      setPhase("failed");
      setMessage(result.error);
      return result;
    },
    []
  );

  return { phase, message, setPhase, setMessage, run };
}

export function ForgotPasswordForm() {
  const translateStaticLabel = usePersianText();
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const emailErrorId = React.useId();
  const [method, setMethod] = useState<"email" | "telegram" | "bale">("email");
  const { phase, message, setPhase, setMessage, run } = useFlow();

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    // `redirectTo` is relative-on-purpose: Better Auth echoes it back as the
    // link target, and an absolute attacker-supplied one would be an open
    // redirect for a token that changes passwords.
    const result = await run(() =>
      method === "email"
        ? requestPasswordReset(email.trim(), "/reset-password")
        : requestBotPasswordReset(email.trim(), method)
    );
    if (result?.ok) {
      setPhase("sent");
      setMessage(
        result.message ??
          "A reset link is on its way to the address on your account. It expires in 15 minutes and works once."
      );
    }
  };

  return (
    <form method="post" onSubmit={onSubmit} className="mt-6 space-y-4" data-flow="forgot-password">
      <div className="min-h-10"><FormMessage phase={phase} message={message} /></div>

      <Field label={translateStaticLabel("Email")}>
        <input
          type="email"
          name="email"
          value={email}
          onChange={(e) => { setEmail(e.target.value); setEmailError(""); }}
          onInvalid={(e) => setEmailError(e.currentTarget.validationMessage)}
          aria-invalid={!!emailError || undefined}
          aria-describedby={emailErrorId}
          required
          autoComplete="email"
          autoFocus
          className={inputClass}
          placeholder="you@example.com"
        />
        <span id={emailErrorId} aria-live="polite" className="min-h-4 text-xs text-danger">{emailError}</span>
      </Field>

      <Field label={translateStaticLabel("Recovery method")}>
        <select
          value={method}
          onChange={(e) => setMethod(e.target.value as "email" | "telegram" | "bale")}
          className={inputClass}
        >
          <option value="email">Email</option>
          <option value="telegram">Telegram bot</option>
          <option value="bale">Bale bot</option>
        </select>
      </Field>

      <SubmitButton
        phase={phase}
        label={method === "email" ? "Send reset link" : "Send reset code"}
        busy="Sending…"
      />

      <p className="pt-1 text-center text-sm text-mist">
        <PersianText text={"Remembered it?"} />{" "}
        <Link href="/login" className="font-semibold text-accent hover:underline">
          <PersianText text={"Back to sign in"} />
        </Link>
      </p>
    </form>
  );
}

export function ResetPasswordForm({ initialToken }: { initialToken: string }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const router = useRouter();
  // Token stays in state, and is cleared once it has been spent — see the note
  // at the top of the file.
  const [token, setToken] = useState(initialToken);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [tokenError, setTokenError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const tokenHintId = React.useId();
  const passwordHintId = React.useId();
  const confirmHintId = React.useId();
  const { phase, message, setPhase, setMessage, run } = useFlow();

  const tooShort = password.length > 0 && password.length < PASSWORD_MIN_LENGTH;
  const mismatch = confirm.length > 0 && password !== confirm;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      setPhase("failed");
      setMessage("This reset link is missing its token. Request a new link and try again.");
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      setPhase("failed");
      setMessage(`Passwords must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setPhase("failed");
      setMessage("The two passwords do not match.");
      return;
    }

    const result = await run(() => resetPasswordWithToken(token, password));
    if (result?.ok) {
      setToken("");
      setPassword("");
      setConfirm("");
      setPhase("done");
      setMessage("Password updated. Every other device has been signed out.");
      // Give the confirmation a beat to be read, then land on a real form.
      setTimeout(() => router.replace("/login?reset=1"), 1400);
    }
  };


  return (
    <form method="post" onSubmit={onSubmit} className="mt-6 space-y-4" data-flow="reset-password">
      <div className="min-h-10"><FormMessage phase={phase} message={message} /></div>

      {(!token || phase === "failed") && (
        <Field label={translateStaticLabel("Reset code")}>
          <input
            type="text"
            value={token}
            onChange={(e) => { setToken(e.target.value.trim().slice(0, 64)); setTokenError(""); }}
            onInvalid={(e) => setTokenError(e.currentTarget.validationMessage)}
            aria-invalid={!!tokenError || undefined}
            aria-describedby={tokenHintId}
            required
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            className={`${inputClass} font-mono`}
            placeholder="Paste the code from your email or recovery bot"
          />
          <span id={tokenHintId} aria-live="polite" className="min-h-4 text-xs text-danger">{tokenError}</span>
        </Field>
      )}

      <Field label={translateStaticLabel("New password")}>
        <input
          type="password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); setPasswordError(""); }}
          onInvalid={(e) => setPasswordError(e.currentTarget.validationMessage)}
          required
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          aria-invalid={tooShort || !!passwordError || undefined}
          aria-describedby={passwordHintId}
          autoComplete="new-password"
          className={inputClass}
          placeholder={translateStaticLabel("At least 8 characters")}
        />
        <span id={passwordHintId} aria-live="polite" className="min-h-4 text-xs text-danger">{tooShort ? `Use at least ${PASSWORD_MIN_LENGTH} characters.` : passwordError}</span>
      </Field>

      <Field label={translateStaticLabel("Repeat it")}>
        <input
          type="password"
          value={confirm}
          onChange={(e) => { setConfirm(e.target.value); setConfirmError(""); }}
          onInvalid={(e) => setConfirmError(e.currentTarget.validationMessage)}
          aria-invalid={mismatch || !!confirmError || undefined}
          aria-describedby={confirmHintId}
          required
          autoComplete="new-password"
          className={inputClass}
        />
        <span id={confirmHintId} aria-live="polite" className="min-h-4 text-xs text-danger">{mismatch ? localizedUi("Those two do not match yet.") : confirmError}</span>
      </Field>

      <SubmitButton phase={phase} label="Change password" busy="Saving…" />
    </form>
  );
}

/**
 * The destination address of a change-email token, or null for an ordinary
 * verification token.
 *
 * Read, not trusted: it only selects the copy on this page. Whether the link
 * works is decided server-side by verifying the signature, and a forged token
 * fails there no matter what this page guessed about it. The parser lives in
 * lib/email-change-token.ts — the same implementation the server uses, so the
 * page and the API can never disagree about what a token says.
 */
function changeEmailTargetOf(token: string): string | null {
  return readChangeEmailToken(token)?.updateTo ?? null;
}

/**
 * The email-verification landing page body.
 *
 * It verifies on mount (the token is only ever in the URL, and a page the user
 * has to click "verify" on is a page where half the links go unused), then offers
 * a resend when that fails.
 *
 * The same page also lands email-CHANGE links: opening one moves the login to
 * the new address, so the copy names the consequence instead of the generic
 * "confirmed". A resend is not offered for those — the resend endpoint mails
 * the CURRENT address on file, which is exactly the address a change is moving
 * away from, so it would send the wrong link to the wrong inbox.
 */
export function VerifyEmailPanel({ token }: { token: string }) {
  const localizedUi = useUiText();
  const changeTarget = token ? changeEmailTargetOf(token) : null;
  const [phase, setPhase] = useState<Phase>(token ? "busy" : "failed");
  const [message, setMessage] = useState(
    token ? "" : "This link is missing its token. Open it from the email we sent, or request a new one."
  );
  // The failure's machine code, when the server sent one. A mapped code means
  // `message` is already the actionable sentence for exactly what happened
  // (see lib/verify-email-copy.ts) — the generic "spent or expired" hint below
  // would then contradict it (an INVALID_USER refusal is not spent, and a
  // CHANGE_TARGET_TAKEN one can never work again). No code = unmapped failure,
  // and the generic hint is the honest fallback.
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);

  React.useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      const result = await verifyEmailToken(token);
      if (cancelled) return;
      if (result.ok) {
        setPhase("done");
        setMessage(
          changeTarget
            ? `Your login email is now ${changeTarget}. Sign in with it from now on — password resets go there too.`
            : "Email confirmed. You can close this tab."
        );
      } else {
        setPhase("failed");
        setMessage(result.error);
        setErrorCode(result.code);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `changeTarget` is derived from `token`; listing it would re-run the spend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="mt-6 space-y-4" data-flow="verify-email" data-phase={phase}>
      <FormMessage phase={phase === "busy" ? "idle" : phase} message={phase === "busy" ? "" : message} />
      {phase === "busy" && (
        <p className="text-sm text-mist">
          {changeTarget ? localizedUi("Moving your login to the new address…") : localizedUi("Confirming your address…")}
        </p>
      )}
      {phase === "done" ? (
        <Link
          href="/"
          className="block w-full rounded-xl bg-accent py-3 text-center text-[15px] font-semibold text-white glow-accent-lg"
        >
          <PersianText text={"Open MatChat"} />
        </Link>
      ) : (
        !changeTarget && <ResendVerificationButton />
      )}
      {phase !== "done" && phase !== "busy" && changeTarget && !errorCode && (
        <p className="text-[13px] leading-snug text-mist">
          <PersianText text={"This link is spent or expired. Request a fresh one from Settings → Privacy & security → Login email."} />
        </p>
      )}
    </div>
  );
}

/**
 * Re-send the verification link for the SIGNED-IN account.
 *
 * It posts to /api/me/email-verification rather than calling Better Auth's
 * endpoint directly: that route derives the address from the session (so the
 * request cannot name a recipient), applies the per-account limit, and reports
 * honestly when the deployment has no mail provider — the last of which a
 * client cannot know.
 *
 * One state deserves special handling: 401. This button also renders on
 * /verify-email, a PUBLIC page a mail client opens in whatever browser is
 * handy — often one with no session. There, the route's honest "Unauthorized"
 * is a dead end unless the UI turns it into the one action that fixes it:
 * sign in (the banner inside the app never hits this branch, because getting
 * the banner requires the session this asks for).
 */
export function ResendVerificationButton({ compact = false }: { compact?: boolean }) {
  const localizedUi = useUiText();
  const [state, setState] = useState<"idle" | "busy" | "sent" | "failed">("idle");
  const [message, setMessage] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);

  const click = async () => {
    setState("busy");
    setMessage("");
    setNeedsSignIn(false);
    try {
      const res = await fetch("/api/me/email-verification", { method: "POST", cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (res.ok) {
        setState("sent");
        setMessage(json.message ?? "Verification email sent.");
      } else if (res.status === 401) {
        setState("failed");
        setNeedsSignIn(true);
        setMessage("This browser is not signed in, so there is no account to resend for.");
      } else {
        setState("failed");
        setMessage(json.error ?? `Could not send it (HTTP ${res.status}).`);
      }
    } catch {
      setState("failed");
      setMessage("Network problem — the request never reached the server.");
    }
  };

  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "space-y-2"}>
      <button
        type="button"
        onClick={click}
        disabled={state === "busy"}
        className={
          compact
            ? "rounded-lg bg-panel-2 px-2.5 py-1 text-[12px] font-semibold text-accent disabled:opacity-60"
            : "w-full rounded-xl bg-panel-2 py-2.5 text-[14px] font-semibold text-accent disabled:opacity-60"
        }
      >
        {state === "busy" ? localizedUi("Sending…") : localizedUi("Resend verification email")}
      </button>
      {message && (
        <span className={`text-[12px] ${state === "failed" ? "text-danger" : "text-mist"}`}>{message}</span>
      )}
      {needsSignIn && (
        <Link
          href="/login"
          className={`font-semibold text-accent hover:underline ${compact ? "text-[12px]" : "block text-[14px]"}`}
        >
          <PersianText text={"Sign in"} />
        </Link>
      )}
    </div>
  );
}
