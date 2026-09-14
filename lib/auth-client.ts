"use client";

import { createAuthClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";

export const authClient = createAuthClient({
  // Same-origin on purpose: the browser reaches the auth API through whatever
  // origin served the page, which is what lets one build run on localhost, a
  // Vercel preview and the production domain without a rebuild. In SSR there is
  // no location, and no client request happens from there.
  baseURL: typeof window !== "undefined" ? window.location.origin : "",
  fetchOptions: {
    credentials: "include",
  },
  plugins: [
    passkeyClient(),
  ],
});

export const { signIn, signUp, useSession } = authClient;

/**
 * Sign out, and forget the realtime resume position.
 *
 * The cursor in sessionStorage names a place in *this account's* event stream.
 * Left behind, the next person to sign in on this browser would ask the server to
 * replay from an id that predates their own first frame — harmless (the server
 * scopes rows by participation) but pointless, and the kind of stale state that
 * turns into a "messages are missing on the first load" bug report.
 */
export const signOut = async (...args: Parameters<typeof authClient.signOut>) => {
  try {
    return await authClient.signOut(...args);
  } finally {
    // Dynamic import keeps the EventSource module out of any bundle that only
    // signs out (the login page), and avoids an import cycle.
    const { resetRealtimeCursor } = await import("@/lib/realtime-client");
    resetRealtimeCursor();
    // Stop playback and clear Media Session so the next account on this device
    // does not inherit a lock-screen entry (or audio) from the previous one.
    const { stop: stopPlayer } = await import("@/lib/player");
    stopPlayer();
  }
};

/**
 * Recovery flows (forgot password / reset / verify email).
 *
 * These are thin wrappers over Better Auth's own endpoints rather than custom
 * API routes, and that is a security choice, not laziness: the token is
 * generated, stored and consumed inside Better Auth (single-use, expiring,
 * deleted on redemption), so there is no second implementation of "is this
 * reset token still valid" for the two to disagree about. Every one of them
 * returns a discriminated result instead of throwing, because a page that only
 * handles success is how "the email never arrived" becomes a silent dead end.
 */
export type AuthFlowResult =
  | { ok: true; message?: string }
  | { ok: false; error: string; code?: string };

/**
 * Normalize the many shapes better-fetch can hand back (Error, APIError with a
 * body, a raw Response) into one sentence that is safe to show.
 */
function toResult(err: unknown, data?: unknown): AuthFlowResult {
  if (!err) {
    const message =
      data && typeof data === "object" && "message" in data
        ? String((data as { message?: unknown }).message ?? "")
        : undefined;
    return { ok: true, message: message || undefined };
  }

  const e = err as {
    message?: string;
    status?: number;
    body?: { message?: string; code?: string };
  };
  const raw = e?.body?.message || e?.message || "Something went wrong. Please try again.";
  const lower = raw.toLowerCase();

  // Never echo a message that could confirm whether an address exists.
  if (lower.includes("not found") || lower.includes("no user") || lower.includes("invalid email")) {
    return {
      ok: true,
      message: "If that address has an account, a link is on its way. Check your inbox and spam folder.",
    };
  }
  if (lower.includes("too many requests") || e?.status === 429) {
    return { ok: false, error: "Too many attempts. Wait a minute and try again.", code: "RATE_LIMITED" };
  }
  return { ok: false, error: raw.slice(0, 240) };
}

/** Ask for a reset link. Reports success only when mail was actually handed over. */
export async function requestPasswordReset(email: string, redirectTo: string): Promise<AuthFlowResult> {
  try {
    const { error, data } = await authClient.requestPasswordReset({ email, redirectTo });
    if (!error) {
      const message =
        data && typeof data === "object" && "message" in data
          ? String((data as { message?: unknown }).message ?? "")
          : undefined;
      return { ok: true, message: message || undefined };
    }
    return mapResetError(error);
  } catch (err) {
    return mapResetError(err);
  }
}

/**
 * Map one forgot-password failure onto a visible error.
 *
 * The server answers every "nothing was sent" case (unknown address, mail
 * service down) with ONE byte-identical 503 body — see
 * app/api/auth/request-password-reset/route.ts — so no message that passes
 * through here can confirm whether an address is registered. Anything that
 * does not have that shape (rate limits, network failures) gets its own copy.
 */
function mapResetError(err: unknown): AuthFlowResult {
  const e = err as {
    status?: number;
    message?: string;
    error?: string;
    code?: string;
    body?: { message?: string; error?: string; code?: string };
  };
  if (e?.status === 429 || /too many|rate limit/i.test([e.message, e.error, e.body?.message].filter(Boolean).join(" "))) {
    return { ok: false, error: "Too many attempts. Wait a minute and try again.", code: "RATE_LIMITED" };
  }
  const raw =
    e?.body?.error || e?.error || e?.body?.message || e?.message ||
    "No reset email was sent. Check the address and try again.";
  return { ok: false, error: raw.slice(0, 240) };
}

/** Exchange a reset token for a new password. */
export async function resetPasswordWithToken(token: string, newPassword: string): Promise<AuthFlowResult> {
  try {
    const { error } = await authClient.resetPassword({ token, newPassword });
    return toResult(error);
  } catch (err) {
    return toResult(err);
  }
}

/** Confirm an email address from a token in the link. */
export async function verifyEmailToken(token: string): Promise<AuthFlowResult> {
  try {
    const { error } = await authClient.verifyEmail({ query: { token } });
    return toResult(error);
  } catch (err) {
    return toResult(err);
  }
}

/**
 * Re-send the verification email for the signed-in account.
 *
 * The email is passed explicitly because Better Auth's endpoint requires it and
 * validates it against the session; a mismatch is its own error, so there is no
 * way to use this to mail a link to somebody else's address.
 */
export async function resendVerificationEmail(email: string): Promise<AuthFlowResult> {
  try {
    const { error } = await authClient.sendVerificationEmail({ email, callbackURL: "/" });
    if (!error) return { ok: true, message: "Verification email sent." };
    const message =
      (error as { body?: { message?: string } }).body?.message ||
      (error as { message?: string }).message ||
      "";
    // Already verified is not a failure worth an error banner.
    if (/already verified/i.test(message)) {
      return { ok: true, message: "That address is already verified." };
    }
    return toResult(error);
  } catch (err) {
    return toResult(err);
  }
}
