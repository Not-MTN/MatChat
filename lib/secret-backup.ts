/**
 * An encrypted, portable copy of this device's secret-chat keys.
 *
 * Why this exists. A secret chat's private key is generated on the device and
 * never leaves it, which is the whole point — and the consequence is that losing
 * the browser profile loses the keys. Every secret conversation becomes
 * unreadable, and because the device comes back with a NEW key pair, the other
 * person is told "identity changed, verify again" for a change that was only a
 * reinstall. That is the correct warning for a real key change and a frustrating
 * one for a new phone, and a backup is the only thing that tells them apart.
 *
 * So: a passphrase-encrypted blob the user keeps somewhere else. It is produced
 * and opened entirely on the device — nothing is uploaded, there is no server
 * endpoint for it, and losing the passphrase loses the backup (there is no
 * recovery, by design; a recovery path would be a copy of your keys that
 * somebody else can read).
 *
 * What is in it, and the one part that is easy to get wrong:
 *
 *   • the per-chat key pairs, and
 *   • the RATCHET STATE — epoch, counter and checkpoints.
 *
 * Ratchet state includes receive checkpoints useful for reading history. Its
 * send position is a snapshot, not a live counter: the original device may
 * have sent more messages after export, or the same backup may be restored
 * multiple times. Import therefore starts a fresh random send epoch on every
 * restore instead of resuming the backed-up counter. Old messages keep their
 * own epoch in their envelopes. Key rotation and removed peer devices can still
 * make some historical messages and attachments unavailable.
 *
 * Deliberately NOT in it: the record of which safety numbers this device has
 * verified. Verification is a statement about a comparison a person made, on a
 * screen they were looking at; it does not survive a move to a device that never
 * showed it. A restored device starts unverified and asks again.
 *
 * Format — one line, so it can be pasted anywhere:
 *
 *   MATCHAT-KEYS-V1:<b64 16-byte salt>:<b64 12-byte iv>:<b64 ciphertext+tag>
 *
 * PBKDF2-HMAC-SHA256 over the passphrase (310k iterations, the current OWASP
 * figure for this hash) produces the AES-256-GCM key; the version prefix is
 * bound as additional authenticated data, so a blob cannot be relabelled as
 * another format. A wrong passphrase and a damaged blob are the same answer —
 * null — because GCM cannot tell them apart and neither should this.
 *
 * No dependencies, like the rest of the secret-chat modules: the same code has to
 * run in the browser and in the test harness.
 */

export const SECRET_BACKUP_PREFIX = "MATCHAT-KEYS-V1";

/** PBKDF2-HMAC-SHA256 iterations. OWASP's current recommendation for this hash. */
export const SECRET_BACKUP_ITERATIONS = 310_000;

/** What a backup carries. Opaque to this module: it seals bytes, not schemas. */
export interface SecretKeyState {
  /** Per-chat keyring entries, exactly as this device stores them. */
  keys: Record<string, unknown>;
  /** Ratchet state per chat — epoch, counter, checkpoints. See the note above. */
  ratchet: Record<string, unknown>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out);
}

function unb64(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const raw = atob(text);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Derive the AES key for a passphrase. Exported so a test can time it. */
async function backupKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  const material = await subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      // Copied into a fresh buffer: some implementations reject a view whose
      // buffer is shared, and this is 16 bytes.
      salt: salt.slice(),
      iterations: SECRET_BACKUP_ITERATIONS,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Seal the key state under a passphrase; returns the one-line blob. */
export async function createSecretKeyBackup(
  state: SecretKeyState,
  passphrase: string
): Promise<string> {
  if (passphrase.length < 8) {
    throw new Error("Use at least 8 characters — this is the only thing standing between a lost phone and your keys.");
  }
  const subtle = globalThis.crypto.subtle;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await backupKey(passphrase, salt);
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(SECRET_BACKUP_PREFIX) },
    key,
    enc.encode(JSON.stringify(state))
  );
  return `${SECRET_BACKUP_PREFIX}:${b64(salt)}:${b64(iv)}:${b64(new Uint8Array(ct))}`;
}

/**
 * Open a backup. Null for a wrong passphrase, a damaged blob, or anything that is
 * not one of ours — deliberately one answer for all three, since a caller cannot
 * act on the difference and neither should it be able to probe for it.
 */
export async function openSecretKeyBackup(
  blob: string,
  passphrase: string
): Promise<SecretKeyState | null> {
  const text = blob.trim();
  if (!text.startsWith(`${SECRET_BACKUP_PREFIX}:`)) return null;
  const parts = text.split(":");
  if (parts.length !== 4) return null;
  const salt = unb64(parts[1]);
  const iv = unb64(parts[2]);
  const ct = unb64(parts[3]);
  if (!salt || !iv || !ct) return null;
  try {
    const key = await backupKey(passphrase, salt);
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(SECRET_BACKUP_PREFIX) },
      key,
      ct
    );
    const parsed = JSON.parse(dec.decode(plain)) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const state = parsed as Partial<SecretKeyState>;
    if (!state.keys || typeof state.keys !== "object") return null;
    if (!state.ratchet || typeof state.ratchet !== "object") return null;
    return { keys: state.keys, ratchet: state.ratchet };
  } catch {
    return null;
  }
}

/**
 * How much of a blob is safe to show back to the user.
 *
 * The blob is encrypted, so showing it is not a leak — but it is long, and a
 * truncated preview with a copy button beats a wall of base64 in a modal.
 */
export function describeSecretKeyBackup(blob: string): { label: string; bytes: number } {
  const parts = blob.split(":");
  const ct = parts[3] ? unb64(parts[3]) : null;
  return {
    label: `${parts[0]}…${blob.slice(-6)}`,
    // Ciphertext minus the GCM tag is the sealed JSON, which is a fair estimate
    // of how much key material is in there.
    bytes: ct ? Math.max(0, ct.byteLength - 16) : 0,
  };
}
