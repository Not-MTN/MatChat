/**
 * The canonical derivation of a secret chat's SAFETY NUMBER: the 60 digits two
 * people read to each other to find out whether they are really talking to one
 * another.
 *
 * Why this exists. The key relay (app/api/secret/[chatId]/key) hands each side
 * the other's public key. That is unavoidable — the two devices have to agree on
 * a key somehow — but it also means a server that is compromised or malicious can
 * hand Alice a key of its own choosing and Bob a different one, and read every
 * message in between. Encryption alone cannot detect that: from the inside, a
 * relayed key looks exactly like a real one. What detects it is a value both
 * sides can compute from the keys they actually hold, and then compare out of
 * band — over a call, in person, anywhere but this server.
 *
 * So the safety number is derived ONLY from public material:
 *
 *   • the two public keys, sorted, so Alice and Bob derive the same number
 *     (a number that depends on who is asking is useless for comparison);
 *   • the chat id, so the same key pair used in two chats yields two numbers —
 *     a number is a statement about THIS conversation, not about a key;
 *   • a fixed domain separator, so this number is not a general-purpose hash of
 *     the keys that some other feature could be tricked into honouring.
 *
 * No private key, no plaintext and no secret ever enters this module, and it
 * imports nothing: the client, the server route and the test harness must all
 * agree byte-for-byte, which is only possible if the derivation is a pure
 * function of its inputs.
 *
 * WHAT THIS DOES AND DOES NOT PROVE. A number that matches on both sides proves
 * the two devices are holding the same pair of public keys. It does NOT prove
 * those keys belong to the people you think — only reading the digits to each
 * other over a channel you already trust does that. And a server that lies about
 * a key will produce a *consistent* lie: it can make both halves of the
 * verification screen agree. What it cannot survive is (a) the out-of-band
 * comparison, and (b) the pinned record this device keeps — see
 * `verifySecretIdentity` in lib/secret-chat.ts, which compares today's number
 * against the one you already trusted and says so out loud when they differ.
 */

/** Bumped only when the derivation changes; a client shows the version it used. */
export const SAFETY_NUMBER_VERSION = 1;

/** Domain separator. Changing it changes every number in the app. */
const DOMAIN = "matchat/secret-chat/safety-number/v1";

/** 12 groups of 5 digits, i.e. the 60-digit format Signal users recognise. */
const GROUP_COUNT = 12;
const DIGITS_PER_GROUP = 5;
export const SAFETY_NUMBER_DIGITS = GROUP_COUNT * DIGITS_PER_GROUP;

/** An X25519 public key: exactly 32 raw bytes, base64-encoded (44 chars, one pad). */
const RAW_X25519_B64 = /^[A-Za-z0-9+/]{43}=$/;

/** The derived number, plus its display grouping. */
export interface SafetyNumber {
  version: number;
  /** 60 digits, no separators — the canonical, comparable form. */
  digits: string;
  /** The same 60 digits as 12 five-digit groups, for rendering. */
  groups: string[];
}

/** Is this string a base64-encoded 32-byte X25519 public key? */
export function isRawX25519PublicKey(value: unknown): value is string {
  return typeof value === "string" && RAW_X25519_B64.test(value);
}

/**
 * Order a key pair canonically.
 *
 * Both sides must derive the same number, so the pair is sorted before hashing:
 * "who is Alice" is not part of the input. A plain code-unit comparison is used
 * deliberately — `localeCompare` varies by ICU build and would make the number
 * platform-dependent, which is the one property it must never have.
 */
export function sortPublicKeys(keys: readonly string[]): string[] {
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * An unambiguous encoding of a list of strings.
 *
 * Length-prefixing means no two distinct inputs can share a byte string: a naive
 * `join("|")` would let `["a|b", "c"]` and `["a", "b|c"]` hash alike, and a
 * derivation that collides on purpose-built inputs is not a fingerprint.
 */
function canonical(parts: readonly string[]): string {
  return parts.map((p) => `${p.length}:${p}`).join("");
}

async function sha256(input: string): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is unavailable in this environment");
  return new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(input)));
}

/**
 * Derive a chat's 60-digit safety number from its two public keys.
 *
 * Returns null — rather than throwing — when the inputs cannot form a number:
 * a missing key (the peer has not published yet), a malformed key, or the
 * degenerate case of the same key on both sides (which is what a relay that
 * answered with the caller's own key would look like, and is never a real pair).
 * A caller that gets null shows "waiting for the other person's key", which is
 * the truth in every one of those cases.
 *
 * Each 5-digit group comes from its own SHA-256 over (domain, chat id, sorted
 * keys, group index), reduced mod 10^5. Deriving the groups independently keeps
 * the format's fixed width without stretching one 32-byte hash into 60 digits.
 */
export async function computeSafetyNumber(
  chatId: string,
  publicKeys: readonly string[]
): Promise<SafetyNumber | null> {
  if (!chatId || publicKeys.length !== 2) return null;
  if (!publicKeys.every(isRawX25519PublicKey)) return null;
  const [lo, hi] = sortPublicKeys(publicKeys);
  if (lo === hi) return null;

  const groups: string[] = [];
  for (let i = 0; i < GROUP_COUNT; i++) {
    const digest = await sha256(canonical([DOMAIN, chatId, lo, hi, String(i)]));
    // Six bytes → a 48-bit integer, well inside the exact range of a double, so
    // the modulo needs no BigInt (the project targets ES2017, and a fingerprint
    // that only computes on a newer runtime would be a fingerprint nobody can
    // check). The reduction is very slightly biased — 2^48 is not a multiple of
    // 10^5 — by about one part in 10^10, which is noise next to the 1-in-10^5
    // chance of two random numbers agreeing on a group.
    let acc = 0;
    for (let byte = 0; byte < 6; byte++) acc = acc * 256 + digest[byte];
    groups.push(String(acc % 100000).padStart(DIGITS_PER_GROUP, "0"));
  }
  const digits = groups.join("");
  return { version: SAFETY_NUMBER_VERSION, digits, groups };
}

/** Re-shape an already-derived digit string into its display groups. */
export function safetyNumberGroups(digits: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < digits.length; i += DIGITS_PER_GROUP) {
    out.push(digits.slice(i, i + DIGITS_PER_GROUP));
  }
  return out;
}

/** "12345 67890 …" — the form a person can read aloud without losing their place. */
export function formatSafetyNumber(digits: string): string {
  return safetyNumberGroups(digits).join(" ");
}

/**
 * Compare two numbers.
 *
 * Fixed-length, branch-free over the digits: the answer to "do these match" is
 * not a secret, but neither is a timing difference worth handing over for free.
 */
export function safetyNumbersEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
