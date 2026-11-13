"use client";

import { createAuthClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";
import { describeVerifyEmailError } from "@/lib/verify-email-copy";
import { leaveAfterAuthChange } from "@/lib/auth-boundary";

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
const signOut = async (...args: Parameters<typeof authClient.signOut>) => {
  try {
    return await authClient.signOut(...args);
  } finally {
    // Dynamic import keeps the EventSource module out of any bundle that only
    // signs out (the login page), and avoids an import cycle.
    const { resetRealtimeCursor } = await import("@/lib/realtime-client");
    resetRealtimeCursor();
    // Local message copies must not survive an explicit sign-out on a shared device.
    const { clearOfflineMessages } = await import("@/lib/offline-messages");
    try { clearOfflineMessages(window.localStorage); } catch { /* storage disabled */ }
    // Stop playback and clear Media Session so the next account on this device
    // does not inherit a lock-screen entry (or audio) from the previous one.
    const { stop: stopPlayer } = await import("@/lib/player");
    stopPlayer();
  }
};

/**
 * Sign out, then replace the document.
 *
 * This is the only sign-out the app exports, on purpose. Signing out and
 * staying in the same document is how the next person to sign in on this
 * browser was shown the previous account's chats (lib/auth-boundary.ts has the
 * whole story), and "remember to navigate properly afterwards" is not a rule
 * that survives five call sites. With one function there is no way to do the
 * first half without the second.
 *
 * The request is allowed to fail: the destination is an auth screen, and the
 * server decides what a browser that reaches it is — a dead cookie is cleared
 * on the way (app/api/session/expire), a live one is sent back into the app.
 */
export async function signOutAndLeave(target = "/login"): Promise<void> {
  await signOut({ fetchOptions: { cache: "no-store" } }).catch(() => {});
  leaveAfterAuthChange(target);
}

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

/** Request a password-reset token through a previously linked recovery bot. */
export async function requestBotPasswordReset(
  email: string,
  provider: "telegram" | "bale"
): Promise<AuthFlowResult> {
  try {
    const response = await fetch("/api/auth/request-bot-password-reset", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, provider }),
    });
    const data = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!response.ok) {
      return { ok: false, error: data.error || "Could not request a reset code. Try another recovery method." };
    }
    return { ok: true, message: data.message };
  } catch {
    return { ok: false, error: "Network problem — check your connection and try again." };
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
    return verifyTokenResult(error);
  } catch (err) {
    return verifyTokenResult(err);
  }
}

/**
 * Map a verify-email failure — through the code table in
 * lib/verify-email-copy.ts FIRST, falling back to the generic mapper.
 *
 * The code-first order is the fix, not a style choice: `toResult`'s
 * enumeration guard turns any message containing "not found" into a SUCCESS
 * ("If that address has an account, a link is on its way"). That is right for
 * forgot-password and badly wrong here — a spent or superseded change link
 * used to arrive as USER_NOT_FOUND ("User not found") and render a green
 * success panel for a login move that never happened. (Better Auth 1.7
 * answers that case with INVALID_TOKEN; USER_NOT_FOUND still exists for an
 * account that is gone, so the guard stays.) Every code this
 * endpoint can answer with gets an actionable sentence instead; only
 * genuinely unknown failures fall through.
 */
function verifyTokenResult(err: unknown): AuthFlowResult {
  if (!err) return { ok: true };
  const e = err as {
    status?: number;
    code?: string;
    message?: string;
    body?: { code?: string; message?: string };
  };
  const code = String(e?.body?.code || e?.code || "").toUpperCase();
  const described = describeVerifyEmailError({
    status: e?.status,
    message: e?.body?.message || e?.message,
    code,
  });
  if (described) return { ok: false, error: described, code: code || undefined };
  return toResult(err);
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

/**
 * Turn an auth failure into something a person can act on.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * The sign-in and sign-up screens used to show `error.message || "Login
 * failed"`. Better Auth's own errors carry a `message`, so that worked — but the
 * wrapper around it (app/api/auth/[...all]/route.ts) can also answer with a
 * deployment problem, and those bodies were shaped `{ error, code }`. The client
 * reads `message`, found none, and rendered a generic failure: on a deployment
 * with no database, or one refusing the address the browser was on, the user saw
 * "Login failed" and the operator had nothing to go on. That is how "login does
 * not work" stays a mystery for an hour when the fix is one environment
 * variable.
 *
 * So: known codes get a sentence that names the cause and the remedy, anything
 * else falls through to the server's own words.
 */
export function describeAuthError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  const e = err as {
    message?: string;
    status?: number;
    code?: string;
    body?: { message?: string; error?: string; code?: string };
  };
  const code = e?.code ?? e?.body?.code ?? "";
  const serverSaid =
    e?.message || e?.body?.message || e?.body?.error || "";

  switch (code) {
    case "INVALID_ORIGIN":
      return "This deployment refused the request because of the address this page was opened from. The server needs this site's URL in BETTER_AUTH_URL (or NEXT_PUBLIC_SITE_URL).";
    case "MISSING_DATABASE_URL":
      return "The server has no database configured, so accounts cannot be used. Set DATABASE_URL and redeploy.";
    case "MISSING_TABLES":
      return "The server's database is missing its tables. Run the migrations (`npm run db:push`) and redeploy.";
    case "RATE_LIMIT_UNAVAILABLE":
      return "The server cannot reach its database right now, so signing in is temporarily blocked. Please try again shortly.";
    case "RATE_LIMIT_EXCEEDED":
      return "Too many attempts. Wait a minute and try again.";
    // Registration. Better Auth's wording for a duplicate address ("User
    // already exists. Use another email.") reads as a refusal; the useful
    // answer is the door to sign in. And its catch-all for a failed insert is
    // "Failed to create user", which is what a person used to see for a taken
    // username before the server started answering that itself
    // (lib/signup-precheck.ts) — kept here for anything that still slips
    // through, because the sentence alone gives nothing to act on.
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "An account with this email already exists. Sign in instead, or use “Forgot password” if you can't get in.";
    case "FAILED_TO_CREATE_USER":
      return "The account couldn't be created. If you already registered with this email or username, sign in instead; otherwise try again in a moment.";
    default:
      break;
  }
  if (e?.status === 429) return "Too many attempts. Wait a minute and try again.";
  // The server's own sentence, when it sent one. Longer than a UI wants is still
  // better than a generic line that hides a configuration error.
  return serverSaid ? serverSaid.slice(0, 240) : fallback;
}
