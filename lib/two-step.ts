import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";

const COOKIE = "mc_2fa";
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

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

function secret(): string {
  return process.env.BETTER_AUTH_SECRET || process.env.AUTH_SECRET || "matchat-dev-secret";
}

export function signTwoStepCookie(userId: string, sessionToken: string): string {
  const exp = Date.now() + 12 * 60 * 60 * 1000;
  const payload = `${userId}.${exp}`;
  const sig = createHmac("sha256", secret()).update(`${payload}.${sessionToken}`).digest("hex");
  return `${payload}.${sig}`;
}

export function readTwoStepCookie(raw: string | undefined, userId: string, sessionToken: string): boolean {
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const [uid, expStr, sig] = parts;
  if (uid !== userId) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = createHmac("sha256", secret()).update(`${uid}.${expStr}.${sessionToken}`).digest("hex");
  try {
    return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

export { COOKIE as TWO_STEP_COOKIE };
