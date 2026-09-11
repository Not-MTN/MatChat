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
 * An envelope is a small JSON object:
 *
 *   { "v": 1, "iv": "<base64 12 bytes>", "ct": "<base64 ciphertext+tag>" }
 *
 *   • `v`  — format version, so a future key-rotation change can be recognised.
 *   • `iv` — the random 96-bit AES-GCM nonce (unique per message).
 *   • `ct` — the AES-256-GCM ciphertext with its 128-bit authentication tag
 *            appended, base64-encoded.
 *
 * The chat id is the GCM AAD, applied at the crypto layer rather than encoded
 * here: the server does not need it to recognise an envelope, and the decrypt
 * step rejects a ciphertext that was not sealed against THIS chat.
 */
export const SECRET_ENVELOPE_VERSION = 1;

export interface SecretEnvelope {
  v: number;
  iv: string;
  ct: string;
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
      o &&
      o.v === SECRET_ENVELOPE_VERSION &&
      typeof o.iv === "string" &&
      o.iv.length >= 12 &&
      o.iv.length <= 64 &&
      typeof o.ct === "string" &&
      o.ct.length > 0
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
  if (o.v !== SECRET_ENVELOPE_VERSION) return null;
  const iv = typeof o.iv === "string" ? o.iv : null;
  const ct = typeof o.ct === "string" ? o.ct : null;
  if (!iv || !ct) return null;
  if (!isBase64(iv) || !isBase64(ct)) return null;
  return { v: SECRET_ENVELOPE_VERSION, iv, ct };
}

/** Cheap base64 well-formedness check (no decoding, no dependency on Node's Buffer). */
function isBase64(s: string): boolean {
  if (s.length === 0 || s.length % 4 === 1) return false;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}
