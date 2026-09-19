/**
 * What a username may be. Shared by the registration form (to say so before
 * the round trip) and the server's sign-up pre-flight (lib/signup-precheck.ts,
 * the rule that actually holds). No imports: this file is bundled into the
 * browser, so it must stay free of anything server-side.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
/** What a handle may be made of, after normalisation. Mirrors the form's input filter. */
export const USERNAME_PATTERN = /^[a-z0-9_.]+$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/** The one-line reason a normalised handle is unacceptable, or null when it is fine. */
export function usernameProblem(username: string): string | null {
  if (username.length < USERNAME_MIN) return `Usernames need at least ${USERNAME_MIN} characters.`;
  if (username.length > USERNAME_MAX) return `Usernames can be at most ${USERNAME_MAX} characters.`;
  if (!USERNAME_PATTERN.test(username)) {
    return "Usernames can only use letters, numbers, dots and underscores.";
  }
  if (!/[a-z0-9]/.test(username)) return "Usernames need at least one letter or number.";
  return null;
}
