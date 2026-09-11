/**
 * The payload inside a verification QR code, and the only comparison that counts.
 *
 * Reading sixty digits aloud over a phone call works, and it is also the part of
 * verification people skip. A QR code carries the same number in a form two
 * phones can exchange in a second, so this exists to make the out-of-band check
 * cheap enough to actually do.
 *
 * What the code contains is deliberately boring:
 *
 *   MATCHAT-VERIFY-V1:<chatId>:<60 digits>
 *
 * No key material. Both halves are public already — the safety number is a hash
 * of the two public keys (see lib/secret-fingerprint.ts), so the code leaks
 * nothing that the chat's key relay does not hand to any participant. It is a
 * convenience for a human comparison, not a channel: scanning somebody's code
 * proves the two DEVICES agree about the keys, which is exactly what the sheet
 * already shows. It does not prove the person is who you think. Only doing this
 * somewhere you already trust them — in person, on a call you recognise — does
 * that, and the sheet still says so.
 *
 * The chat id is in the payload for one reason, and it matters: a code from a
 * DIFFERENT chat must not verify this one. Two chats can share a participant, and
 * accepting a code that was generated elsewhere would let a plausible-looking
 * screenshot stand in for the real comparison.
 *
 * Dependency-free on purpose, like the fingerprint module: the comparison has to
 * behave identically in the browser and in the test harness.
 */
import { SAFETY_NUMBER_DIGITS } from "./secret-fingerprint";

export const VERIFY_QR_PREFIX = "MATCHAT-VERIFY-V1";

/** What a scanned code turned out to be, as an answer rather than a boolean. */
export type VerifyQrVerdict =
  /** Same chat, same number: the two devices agree. */
  | "match"
  /** Same chat, different number — the interception warning, not a shrug. */
  | "mismatch"
  /** A real code, but generated in another chat. Never counts as verification. */
  | "wrong-chat"
  /** Not a code this app wrote, or one that has been damaged. */
  | "unreadable";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Build the string a QR code carries. */
export function buildVerifyQrPayload(chatId: string, digits: string): string {
  return `${VERIFY_QR_PREFIX}:${chatId}:${digits}`;
}

/** Take a scanned string apart; null if it is not one of ours. */
export function parseVerifyQrPayload(raw: string): { chatId: string; digits: string } | null {
  const text = raw.trim();
  if (!text.startsWith(`${VERIFY_QR_PREFIX}:`)) return null;
  const rest = text.slice(VERIFY_QR_PREFIX.length + 1);
  // Split from the right: a chat id never contains a colon, and neither do the
  // digits, so the last colon is the separator even if something odd precedes it.
  const at = rest.lastIndexOf(":");
  if (at <= 0) return null;
  const chatId = rest.slice(0, at);
  const digits = rest.slice(at + 1);
  if (!UUID.test(chatId)) return null;
  if (!new RegExp(`^\\d{${SAFETY_NUMBER_DIGITS}}$`).test(digits)) return null;
  return { chatId, digits };
}

/**
 * Compare a scanned code against what THIS device derived for THIS chat.
 *
 * The order of the checks is the point: a code from the wrong chat is reported as
 * such before any digit comparison happens, so a matching number in the wrong
 * context can never be presented as a match here.
 */
export function judgeVerifyQrPayload(
  raw: string,
  chatId: string,
  digits: string
): VerifyQrVerdict {
  const parsed = parseVerifyQrPayload(raw);
  if (!parsed) return "unreadable";
  if (parsed.chatId !== chatId) return "wrong-chat";
  return parsed.digits === digits ? "match" : "mismatch";
}
