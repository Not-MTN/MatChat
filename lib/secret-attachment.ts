/**
 * The wire shape of an ENCRYPTED ATTACHMENT, and the one check the server is
 * allowed to run on it.
 *
 * A secret chat's text travels as an envelope (lib/secret-envelope.ts) and its
 * files used to be refused outright, because a file uploaded the ordinary way
 * would sit in object storage as plaintext — encryption that stops at the caption
 * is not encryption. The fix is to encrypt the bytes on the device and upload the
 * ciphertext, which needs the storage layer to know nothing at all: the same
 * intent, the same object key, the same bytes-shaped payload, just unreadable.
 *
 * What the server cannot see is *whether* a client actually did that. So each
 * encrypted attachment carries a small, server-visible marker:
 *
 *   enc = { "v": 2, "e": "<base64 12 bytes>", "n": 41, "iv": "…", "len": 4096 }
 *
 *   • `v`   — format version. Version 1 markers are still READ (they name the
 *             long-lived session key rather than a place in the chain) but
 *             nothing writes one any more.
 *   • `e`   — the sender's ratchet epoch, and `n` its position in that chain:
 *             the file is sealed with the same kind of one-per-item key as a
 *             message, so one leaked key opens one file and not the whole
 *             history. The recipient needs both to find the key, which is why
 *             they are stored rather than derived.
 *   • `iv`  — this file's random 96-bit AES-GCM nonce. Never reused: a fresh one
 *             per file, exactly like the per-message nonce in the text envelope.
 *   • `len` — the length of the stored ciphertext, GCM tag included, so a
 *             recipient knows what it is about to download and can refuse a
 *             truncated object instead of failing inside the cipher.
 *
 * The marker is the server's only evidence, and it is used as such: an attachment
 * in a secret chat with no well-formed `enc` is refused, because the alternative
 * is a bug on one client quietly turning the chat into a plaintext file drop.
 * That check is structural — the server cannot and must not verify the
 * ciphertext, and nothing here does any cryptography.
 *
 * WHAT IS NOT ENCRYPTED. The bytes are. The metadata around them is not: the
 * filename, the mime type, the dimensions and the size travel as ordinary
 * attachment fields, because the client needs them to lay the message out before
 * it has downloaded anything. That is the same trade Signal and Telegram make,
 * and it is worth stating out loud: a secret chat hides what you sent, not the
 * fact that you sent a 2.4 MB PNG called "passport-scan.png".
 */
/** The version this client writes. */
export const SECRET_ATTACHMENT_VERSION = 4;
/** Markers still readable: files sealed before the chain existed. */
export const SECRET_ATTACHMENT_LEGACY_VERSIONS = [1, 2, 3];

/** AES-GCM's tag is 128 bits, so even an empty file produces 16 ciphertext bytes. */
export const GCM_TAG_BYTES = 16;

/** A 96-bit nonce is 12 bytes, which is exactly 16 unpadded base64 characters. */
const IV_B64 = /^[A-Za-z0-9+/]{16}$/;

export interface SecretAttachmentEnvelope {
  v: number;
  /** base64 of the 12-byte IV this file was sealed with. */
  iv: string;
  /** Stored ciphertext length in bytes, GCM tag included. */
  len: number;
  /** Ratchet epoch this file's key came from (v2, 1:1 chats). */
  e?: string;
  /** Position in that chain (v2, 1:1 chats). */
  n?: number;
  /**
   * Group key generation this file's key was wrapped under (v3).
   *
   * A group has no pairwise chain to put a file on — the file has to be openable
   * by every member, and each member's chain with the sender is a different chain.
   * So the file gets its own random key, and that key is wrapped with the group
   * key everybody already holds. The generation says which one, because the key
   * rotates when membership changes.
   */
  g?: number;
  /** The wrapped file key: { iv, ct }, both base64 (v3). */
  gk?: { iv: string; ct: string };
  /** Sending device (v4) — a message row records the sender USER, not the device. */
  d?: string;
  /**
   * One wrapped copy of the file key per recipient device (v4).
   *
   * A 1:1 file used to be sealed under a single chain key, which meant exactly one
   * of the other person's devices could open it — a phone and a laptop, one
   * working thumbnail and one that never loads. The file still gets its own random
   * key, but now that key is wrapped once per device, each under that device's own
   * ratchet position, so every device can open it and no two devices share a key.
   */
  k?: Record<string, { e: string; n: number; iv: string; ct: string }>;
}

/** Is this value shaped like an attachment encryption marker? */
export function isSecretAttachmentEnvelope(value: unknown): boolean {
  return parseSecretAttachmentEnvelope(value) !== null;
}

/**
 * Parse and structurally validate a marker; null for anything else.
 *
 * `null` and "not encrypted" are the same answer, which is what the server's
 * refusal rule needs: an ordinary chat's attachments have no marker and must keep
 * working, while a secret chat's attachment without one is refused.
 */
export function parseSecretAttachmentEnvelope(value: unknown): SecretAttachmentEnvelope | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  const known =
    o.v === SECRET_ATTACHMENT_VERSION ||
    (typeof o.v === "number" && SECRET_ATTACHMENT_LEGACY_VERSIONS.includes(o.v));
  if (!known) return null;
  if (typeof o.iv !== "string" || !IV_B64.test(o.iv)) return null;
  if (typeof o.len !== "number" || !Number.isInteger(o.len) || o.len < GCM_TAG_BYTES) return null;
  if (o.v === 4) {
    if (typeof o.d !== "string" || o.d.length === 0) return null;
    const k = o.k as Record<string, unknown> | undefined;
    if (!k || typeof k !== "object" || Object.keys(k).length === 0) return null;
    const out: SecretAttachmentEnvelope["k"] = {};
    for (const [deviceId, entry] of Object.entries(k)) {
      const w = entry as Record<string, unknown> | undefined;
      if (!w || typeof w !== "object") return null;
      if (typeof w.e !== "string" || !IV_B64.test(w.e)) return null;
      if (typeof w.n !== "number" || !Number.isInteger(w.n) || w.n < 0) return null;
      if (typeof w.iv !== "string" || !IV_B64.test(w.iv)) return null;
      if (typeof w.ct !== "string" || w.ct.length === 0) return null;
      out[deviceId] = { e: w.e, n: w.n, iv: w.iv, ct: w.ct };
    }
    return { v: 4, iv: o.iv, len: o.len, d: o.d, k: out };
  }
  if (o.v === 3) {
    // A group marker whose wrapped key is missing or malformed cannot be opened by
    // anybody, so it is not a marker — the same rule that applies to a v2 marker
    // that has lost its chain position.
    if (typeof o.g !== "number" || !Number.isInteger(o.g) || o.g < 0) return null;
    const gk = o.gk as Record<string, unknown> | undefined;
    if (!gk || typeof gk !== "object") return null;
    if (typeof gk.iv !== "string" || !IV_B64.test(gk.iv)) return null;
    if (typeof gk.ct !== "string" || gk.ct.length === 0) return null;
    return { v: 3, iv: o.iv, len: o.len, g: o.g, gk: { iv: gk.iv, ct: gk.ct } };
  }
  if (o.v === 2) {
    if (typeof o.e !== "string" || !IV_B64.test(o.e)) return null;
    if (typeof o.n !== "number" || !Number.isInteger(o.n) || o.n < 0) return null;
    return { v: 2, iv: o.iv, len: o.len, e: o.e, n: o.n };
  }
  return { v: o.v as number, iv: o.iv, len: o.len };
}

/** Build the marker a client attaches to an encrypted upload. */
export function buildSecretAttachmentEnvelope(
  ivB64: string,
  ciphertextBytes: number,
  chain: { e: string; n: number }
): SecretAttachmentEnvelope {
  return { v: 2, iv: ivB64, len: ciphertextBytes, e: chain.e, n: chain.n };
}

/** Build the marker for a 1:1 file sealed once per recipient device. */
export function buildPerDeviceAttachmentEnvelope(
  ivB64: string,
  ciphertextBytes: number,
  senderDeviceId: string,
  per: Record<string, { e: string; n: number; iv: string; ct: string }>
): SecretAttachmentEnvelope {
  return { v: 4, iv: ivB64, len: ciphertextBytes, d: senderDeviceId, k: per };
}

/** Build the marker for a file sealed in a secret GROUP. */
export function buildGroupAttachmentEnvelope(
  ivB64: string,
  ciphertextBytes: number,
  generation: number,
  wrapped: { iv: string; ct: string }
): SecretAttachmentEnvelope {
  return { v: 3, iv: ivB64, len: ciphertextBytes, g: generation, gk: wrapped };
}

/** Anything that carries an attachment's encryption marker, as it crosses the wire. */
export interface AttachmentEnvelopeCarrier {
  enc?: unknown;
  /** Stored size, when the client knows it — cross-checked against `enc.len`. */
  size?: number | null;
}

/**
 * The server's rule for a secret chat's attachments: every one of them must carry
 * a well-formed marker, and the marker's length must agree with the size the
 * upload actually stored.
 *
 * Returns null when the set is clean, or a human-readable reason to refuse it.
 * The size check is the part that is easy to skip and worth having: it is the
 * only place a client that claims encryption while uploading something else can
 * be caught without decrypting anything. An attachment with no size at all
 * (legacy rows) is not failed for it — the marker alone is already the promise.
 */
export function secretAttachmentViolation(
  attachments: readonly AttachmentEnvelopeCarrier[] | null | undefined
): string | null {
  if (!attachments?.length) return null;
  for (const a of attachments) {
    const enc = parseSecretAttachmentEnvelope(a.enc);
    if (!enc) return "Secret chat attachments must be encrypted";
    if (typeof a.size === "number" && a.size > 0 && a.size !== enc.len) {
      return "Secret attachment size does not match its ciphertext";
    }
  }
  return null;
}
