import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { derivedSecret } from "@/lib/secrets";

/**
 * Two-step verification: the scrypt hash lives in the database (see
 * lib/queries.ts + user_settings.two_step_hash) and this module handles the
 * short-lived cookie that says "this session has cleared it".
 *
 * ── WHY THE COOKIE IS SIGNED, AND WITH WHAT ─────────────────────────────────
 * The cookie is `userId.expiry.hmac`. It is stateless on purpose: the check
 * happens on every gated request, and a DB round trip per request to answer
 * "did this session already unlock?" would double the load on the hottest path
 * in the app.
 *
 * The HMAC key used to be `process.env.BETTER_AUTH_SECRET || "matchat-dev-secret"`.
 * A committed fallback for a key that decides whether a person gets past their
 * second factor is the worst possible default: with it, anyone could mint an
 * `mc_2fa` cookie offline and walk past two-step entirely. It now comes from
 * `derivedSecret()`, which fails closed in production, and it is *derived* with
 * a purpose tag rather than being the master key itself, so a signature valid
 * for one purpose can never be replayed as another.
 *
 * ── WHY IT IS BOUND TO THE SESSION TOKEN ─────────────────────────────────────
 * The payload is mixed with the current session token, so a leaked unlock
 * cookie is useless in any other session, and revoking the session (logout,
 * "log out everywhere", password change) revokes the unlock with it. There is
 * no separate "unlocked" flag sitting in the database outliving its session.
 */
const COOKIE = "mc_2fa";
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

/** How long one unlock stays valid. Short by design — see `unlockMaxAgeSeconds`. */
const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Attributes of the unlock cookie, shared by every place that sets it.
 *
 * `secure` follows the same rule Better Auth itself uses for session cookies
 * (`NODE_ENV === "production"`), so an unlock can never travel over plain HTTP.
 */
export function unlockCookieAttributes(production = process.env.NODE_ENV === "production") {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: production,
    path: "/",
    maxAge: Math.floor(UNLOCK_TTL_MS / 1000),
  };
}

function key(): string {
  return derivedSecret("matchat/two-step-cookie/v1");
}

export function hashTwoStepPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P });
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyTwoStepPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, salt, expected.length, { N, r: R, p: P });
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function signTwoStepCookie(userId: string, sessionToken: string): string {
  const exp = Date.now() + UNLOCK_TTL_MS;
  const payload = `${userId}.${exp}`;
  const sig = createHmac("sha256", key()).update(`${payload}.${sessionToken}`).digest("hex");
  return `${payload}.${sig}`;
}

/** One SHA-256 HMAC rendered as lowercase hex — the only accepted signature shape. */
const HEX64 = /^[0-9a-f]{64}$/;
/** A userId as this app mints them (uuid v4), so a stray dot cannot re-split the payload. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readTwoStepCookie(raw: string | undefined, userId: string, sessionToken: string): boolean {
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const [uid, expStr, sig] = parts as [string, string, string];
  if (uid !== userId) return false;
  // Format gates before any comparison. `Buffer.from(x, "hex")` silently ignores
  // a trailing odd nibble and non-hex characters, so "sig" + "x" would otherwise
  // decode to the *same* bytes as "sig" — an attacker who appends garbage to a
  // captured cookie still cannot forge one, but the parser would be accepting
  // inputs it believes it validated. Same for a userId containing a dot, which
  // would re-split into a different payload.
  if (!HEX64.test(sig)) return false;
  if (!/^[0-9]{1,20}$/.test(expStr)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  if (UUID.test(uid) !== UUID.test(userId)) return false;
  const expected = createHmac("sha256", key()).update(`${uid}.${expStr}.${sessionToken}`).digest("hex");
  try {
    return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

export { COOKIE as TWO_STEP_COOKIE };
export { UNLOCK_TTL_MS as TWO_STEP_UNLOCK_TTL_MS };
