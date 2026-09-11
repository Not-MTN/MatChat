/**
 * The wire format of a secret-chat message body, and the checks the SERVER is
 * allowed to run on it.
 *
 * Secret chats are end-to-end encrypted: the sender's device encrypts the text,
 * the recipient's device decrypts it, and the server only ever stores the
 * ciphertext. That puts the format definition in a deliberately shared,
 * dependency-free module — the client builds and reads envelopes, the server
 * only *recognises* and *refuses malformed* ones. It cannot decrypt them, and
 * nothing here does any cryptography.
 *
 * An envelope is a small JSON object. Version 1, the format the first secret
 * chats used, carries only a nonce and ciphertext:
 *
 *   { "v": 1, "iv": "<base64 12 bytes>", "ct": "<base64 ciphertext+tag>" }
 *
 * Version 2 adds the ratchet position, so every message is sealed under its own
 * key instead of one key for the life of the chat (see lib/secret-chat.ts):
 *
 *   { "v": 2, "e": "<base64 12 bytes>", "n": 41, "iv": "…", "ct": "…" }
 *
 *   • `v`  — format version. Both are still READABLE; only 2 is written.
 *   • `e`  — the sender's ratchet epoch: random per key pair, so a device that
 *            loses its counter starts a new chain instead of reusing a key.
 *   • `n`  — the message's position in that chain.
 *   • `iv` — the random 96-bit AES-GCM nonce (unique per message).
 *   • `ct` — the AES-256-GCM ciphertext with its 128-bit authentication tag
 *            appended, base64-encoded.
 *
 * The chat id is the GCM AAD, applied at the crypto layer rather than encoded
 * here: the server does not need it to recognise an envelope, and the decrypt
 * step rejects a ciphertext that was not sealed against THIS chat.
 */
/** The version this client writes. */
export const SECRET_ENVELOPE_VERSION = 2;
/** Every version this client can still open — old chats must keep working. */
export const SECRET_ENVELOPE_LEGACY_VERSIONS = [1];

export interface SecretEnvelope {
  v: number;
  iv: string;
  ct: string;
  /** Ratchet epoch (v2): base64 of 12 random bytes, fixed for a key pair. */
  e?: string;
  /** Position in the sender's ratchet chain (v2). */
  n?: number;
}

/**
 * Is this string shaped like a secret envelope?
 *
 * Used on the client as a fast path (only envelopes are worth decrypting) and on
 * the server as the guard that rejects plaintext-shaped content in a secret
 * chat. The check is structural, not cryptographic — the server cannot and must
 * not verify the ciphertext, only that a secret chat is not being handed
 * plaintext by a buggy client.
 */
export function isSecretEnvelope(content: string | null | undefined): boolean {
  if (!content || content.length < 24 || content[0] !== "{") return false;
  try {
    const o = JSON.parse(content) as Record<string, unknown>;
    return (
      !!o &&
      isKnownVersion(o.v) &&
      typeof o.iv === "string" &&
      o.iv.length >= 12 &&
      o.iv.length <= 64 &&
      typeof o.ct === "string" &&
      o.ct.length > 0 &&
      // A v2 envelope without its ratchet position is not decryptable by
      // anyone, so it is not an envelope: refusing it here keeps the server from
      // storing a row no client could ever read.
      (o.v === SECRET_ENVELOPE_VERSION
        ? typeof o.e === "string" && o.e.length >= 12 && Number.isInteger(o.n)
        : true)
    );
  } catch {
    return false;
  }
}

/**
 * Parse and structurally validate an envelope.
 *
 * Returns null for anything that is not an envelope — including plaintext, which
 * is exactly what the server needs to distinguish. `base64` is validated here so
 * a corrupt row cannot reach the (client-side) decoder as garbage it must
 * survive.
 */
export function parseSecretEnvelope(content: string | null | undefined): SecretEnvelope | null {
  if (!content || content[0] !== "{") return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!isKnownVersion(o.v)) return null;
  const v = o.v as number;
  const iv = typeof o.iv === "string" ? o.iv : null;
  const ct = typeof o.ct === "string" ? o.ct : null;
  if (!iv || !ct) return null;
  if (!isBase64(iv) || !isBase64(ct)) return null;
  if (v === SECRET_ENVELOPE_VERSION) {
    const e = typeof o.e === "string" ? o.e : null;
    const n = o.n;
    if (!e || !isBase64(e) || typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
    return { v, iv, ct, e, n };
  }
  return { v, iv, ct };
}

function isKnownVersion(v: unknown): boolean {
  return (
    v === SECRET_ENVELOPE_VERSION ||
    (typeof v === "number" && SECRET_ENVELOPE_LEGACY_VERSIONS.includes(v))
  );
}

/** Cheap base64 well-formedness check (no decoding, no dependency on Node's Buffer). */
function isBase64(s: string): boolean {
  if (s.length === 0 || s.length % 4 === 1) return false;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}
