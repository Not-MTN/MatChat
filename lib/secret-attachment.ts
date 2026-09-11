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
export const SECRET_ATTACHMENT_VERSION = 2;
/** Markers still readable: files sealed before the chain existed. */
export const SECRET_ATTACHMENT_LEGACY_VERSIONS = [1];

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
  /** Ratchet epoch this file's key came from (v2). */
  e?: string;
  /** Position in that chain (v2). */
  n?: number;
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
  if (o.v === SECRET_ATTACHMENT_VERSION) {
    // A v2 marker that has lost its chain position cannot be opened by anybody,
    // so it is not a marker: refusing it here is what stops a client from
    // uploading a file it sealed with a key it never recorded.
    if (typeof o.e !== "string" || !IV_B64.test(o.e)) return null;
    if (typeof o.n !== "number" || !Number.isInteger(o.n) || o.n < 0) return null;
    return { v: SECRET_ATTACHMENT_VERSION, iv: o.iv, len: o.len, e: o.e, n: o.n };
  }
  return { v: o.v as number, iv: o.iv, len: o.len };
}

/** Build the marker a client attaches to an encrypted upload. */
export function buildSecretAttachmentEnvelope(
  ivB64: string,
  ciphertextBytes: number,
  chain: { e: string; n: number }
): SecretAttachmentEnvelope {
  return { v: SECRET_ATTACHMENT_VERSION, iv: ivB64, len: ciphertextBytes, e: chain.e, n: chain.n };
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
