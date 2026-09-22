/**
 * Reading (never trusting) the email-change verification token.
 *
 * Better Auth funnels both email flows through one signed HS256 JWT:
 *
 *   • ordinary verification → payload `{ email }`
 *   • email CHANGE          → payload `{ email, updateTo }` — `email` is the
 *     address that is the login TODAY, `updateTo` the address the link moves
 *     it to when redeemed.
 *
 * Three places need to tell the two apart and name the destination:
 *
 *   • lib/auth.ts — to pick the mail template that describes what the link
 *     actually does, and to stamp the delivery outcome for the wrapper route;
 *   • app/api/auth/[...all]/route.ts — to pre-flight the redemption of a
 *     CHANGE link (is the destination still free?) and to notify the old
 *     inbox after a successful move;
 *   • components/auth/RecoveryForms.tsx — to show copy that names the
 *     consequence ("your login is now …") instead of the generic "confirmed".
 *
 * All three used to carry their own copy of this parser, which is how the
 * server and the browser came to disagree about details (one lowercased, one
 * did not; one required both fields, one did not). This module is the single
 * implementation, and it is deliberately runtime-agnostic: `atob` +
 * `TextDecoder` exist in every browser AND in Node ≥ 16, so the same file is
 * importable from a client component and from a route handler (a `Buffer`
 * version would break the browser bundle; a `window` version would break the
 * server).
 *
 * ── READ, NOT TRUST ────────────────────────────────────────────────────────
 * The payload is parsed WITHOUT verifying the signature, because nothing here
 * can — the signing key stays inside Better Auth. That is safe only because
 * every consumer uses the result for copy, telemetry, or a *pre-flight check*,
 * and the authoritative decision (does this link move an account?) is always
 * Better Auth's, verifying the signature this function never sees:
 *
 *   • a forged token fails redemption no matter what this parser returned;
 *   • the pre-flight refusal (destination taken) fires for forged tokens too —
 *     refusing a redemption that was going to fail anyway discloses nothing;
 *   • the completion notice to the old inbox is sent ONLY after Better Auth
 *     answered `status: true` for the same token string, so the address being
 *     notified is the one inside a signature-verified payload (parsing the
 *     same verified string twice cannot yield different bytes).
 */

/** The two addresses a change-email token names, both lowercased. */
export type ChangeEmailTokenPayload = {
  /** The address that is the login today — where the link was requested from. */
  email: string;
  /** The address the account moves to when the link is redeemed. */
  updateTo: string;
};

/**
 * Parse a verification token; return its change payload, or null when it is
 * not a change-email token (ordinary verification, malformed, or forged —
 * the caller cannot tell those apart, and never needs to).
 */
export function readChangeEmailToken(token: string): ChangeEmailTokenPayload | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    // atob needs standard-base64 padding; JWT segments are base64url.
    const padded = segment
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(segment.length / 4) * 4, "=");
    const bin = atob(padded);
    // atob decodes to latin1 code units; round-trip through bytes so a
    // non-ASCII address (rare, but legal in a display sense) survives.
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as {
      email?: unknown;
      updateTo?: unknown;
    };
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
    const updateTo = typeof payload.updateTo === "string" ? payload.updateTo.toLowerCase() : null;
    if (!email?.includes("@") || !updateTo?.includes("@")) return null;
    return { email, updateTo };
  } catch {
    return null;
  }
}
