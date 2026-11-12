/**
 * What a failed verification/change link says to the person who clicked it.
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 * Redeeming a link (`GET /api/auth/verify-email`) fails in several distinct
 * ways, and Better Auth answers each with a two-word machine string:
 *
 *   • `TOKEN_EXPIRED`  — "Token expired"
 *   • `INVALID_TOKEN`  — "Invalid token" (also a spent or superseded change
 *                        link, since Better Auth 1.7 — see the case below)
 *   • `USER_NOT_FOUND` — "User not found"
 *   • `INVALID_USER`   — "Invalid user"
 *
 * Two of these were worse than cryptic in the UI:
 *
 *   1. The shared error mapper in lib/auth-client.ts treats any message
 *      containing "not found" as the forgot-password enumeration guard and
 *      turns it into a SUCCESS ("If that address has an account, a link is on
 *      its way"). Applied to a spent or superseded change link — whose
 *      `USER_NOT_FOUND` means "the old address is no longer this account's
 *      login" — the verify-email page rendered a green success panel for a
 *      change that had not happened. A false success on a credential flow is
 *      the worst possible answer: the user closes the tab believing their
 *      login moved.
 *   2. `INVALID_USER` fires when the link is opened in a browser signed in as
 *      a DIFFERENT account — extremely common, because people click mail
 *      links in whatever browser is open. "Invalid user" gives them nothing to
 *      do; the fix (sign out, or open in a private window) is knowable.
 *
 * So the verify-email client path maps codes through this table BEFORE the
 * generic mapper ever sees the message. Every entry states what happened and
 * what to do next, in the words the settings screens use ("Settings →
 * Privacy & security → Login email"), so the instructions survive a redesign
 * of one surface without going stale in another.
 *
 * The two codes at the bottom are our own, from the wrapper around the GET
 * handler (app/api/auth/[...all]/route.ts): `CHANGE_TARGET_TAKEN` when the
 * destination address was registered by someone else after the link was sent,
 * and `VERIFY_FAILED` when redemption failed server-side for any other
 * reason. Both arrive with a ready-made human message, which is preferred —
 * the entries here are the fallback if the body is missing one.
 *
 * This module has no imports and no runtime dependencies on purpose: the
 * client bundle uses it, the auth-client wrapper uses it, and
 * scripts/verify-email-change.ts asserts the table without dragging
 * better-auth/react into Node.
 */

/** The failure as it arrives from better-fetch: status, message, machine code. */
export type VerifyEmailFailure = {
  status?: number;
  message?: string;
  code?: string;
};

/**
 * Human copy for a known failure code, or null when the code is not one this
 * flow produces (the caller then falls back to its generic mapping).
 */
export function describeVerifyEmailError(failure: VerifyEmailFailure): string | null {
  const code = (failure.code ?? "").trim().toUpperCase();
  const serverMessage = failure.message?.trim();
  switch (code) {
    case "TOKEN_EXPIRED":
      return "This link has expired. Sign in and request a fresh one — Settings → Privacy & security → Login email for a change link, or the Resend button on the confirmation banner for a signup link.";
    case "INVALID_TOKEN":
      // Two different stories share this code. A token that will not parse or
      // verify is one. The other is far more common: since Better Auth 1.7 a
      // change link is bound to the account, so a link that was ALREADY USED
      // (or replaced by a newer request) is refused here too, because the
      // address it was issued for is no longer the account's login. The
      // sentence has to be true for both, and must not tell somebody whose
      // change went through that their link was "altered in transit".
      return "This link can't be used: it has already been used, a newer one replaced it, or it was copied incompletely. If you have already confirmed, you're done — sign in with your current address. Otherwise open the link straight from the email, or request a fresh one.";
    case "USER_NOT_FOUND":
      // NOT "no such account": on a change link this means the address the
      // link was issued for is no longer this account's login — it was already
      // redeemed, or a newer change request superseded it.
      return "This link was issued for an address that is no longer this account's login — it has already been used, or a newer request replaced it. Sign in and start again if you still want the change.";
    case "INVALID_USER":
      return "This browser is signed in as a different account, so the link was refused. Sign out — or open the link in a private window — and try again.";
    case "CHANGE_TARGET_TAKEN":
      return (
        serverMessage ||
        "That address was registered by another account after this link was sent, so the email change cannot complete. Your login is unchanged — sign in and start the change again with a different address."
      );
    case "VERIFY_FAILED":
      return (
        serverMessage ||
        "The confirmation could not be completed just now. Try the link again; if it keeps failing, sign in and request a new one."
      );
    default:
      return null;
  }
}

/**
 * The codes this table owns — asserted against the codes the server actually
 * returns by scripts/verify-email-change.ts, so a renamed constant on either
 * side fails a check instead of silently degrading to "Invalid user".
 */
export const VERIFY_EMAIL_ERROR_CODES = [
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
  "USER_NOT_FOUND",
  "INVALID_USER",
  "CHANGE_TARGET_TAKEN",
  "VERIFY_FAILED",
] as const;
