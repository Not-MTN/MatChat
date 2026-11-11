"use client";

/**
 * Browser side of secret chats: the keyring and the cryptography.
 *
 * This module is the ONLY place a secret chat's plaintext ever exists. The
 * server stores and relays envelopes (see lib/secret-envelope.ts) and public
 * keys; everything that could decrypt lives here, on the device, and is never
 * sent anywhere. Two facts pin that down:
 *
 *   • The private X25519 key is generated here and kept in localStorage — the
 *     server is only ever handed the PUBLIC half, which is the point of the
 *     handshake. Keys are per-device and per-chat, like a classic secret chat:
 *     they are not synced across your other devices.
 *
 *   • The derived AES key is cached in memory, keyed by (chat, peer public key),
 *     so a message decrypts once per key establishment and never touches disk.
 */
import type { SecretKeyState } from "./secret-backup";
import { thisDeviceId, thisDeviceLabel } from "./secret-device";
import {
  isSecretEnvelope,
  parseSecretEnvelope,
  type SecretEnvelope,
} from "./secret-envelope";
import {
  buildGroupAttachmentEnvelope,
  buildPerDeviceAttachmentEnvelope,
  buildSecretAttachmentEnvelope,
  type SecretAttachmentEnvelope,
} from "./secret-attachment";
import {
  SAFETY_NUMBER_VERSION,
  computeSafetyNumber,
  safetyNumberGroups,
  safetyNumbersEqual,
  type SafetyNumber,
} from "./secret-fingerprint";

const KEYRING_KEY = "matchat.secretChatKeys.v1";
const HKDF_SALT = "matchat/secret-chat/v1";
const HKDF_INFO = "aes-256-gcm";

/** One device's key material for one secret chat. Public key is base64 of the raw 32 bytes. */
export interface SecretKeyPair {
  /** Private key, base64 of the PKCS#8 X25519 key. */
  priv: string;
  /** Public key, base64 of the raw 32 bytes — the only half the server ever sees. */
  pub: string;
  /** Whether this public key has been published to the server for this chat. */
  published: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function bufToB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return globalThis.btoa(bin);
}

function b64ToBuf(b64: string): ArrayBuffer {
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function loadKeyring(): Record<string, SecretKeyPair> {
  const raw = storage()?.getItem(KEYRING_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, SecretKeyPair>;
    const out: Record<string, SecretKeyPair> = {};
    for (const [chatId, pair] of Object.entries(parsed)) {
      if (pair && typeof pair.priv === "string" && typeof pair.pub === "string") {
        out[chatId] = { priv: pair.priv, pub: pair.pub, published: !!pair.published };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveKeyring(ring: Record<string, SecretKeyPair>): void {
  const store = storage();
  if (!store) throw new Error("Secret chats require persistent browser storage for encryption keys.");
  store.setItem(KEYRING_KEY, JSON.stringify(ring));
}

/**
 * Key pairs being generated right now, by chat.
 *
 * "Get the key, or make one" is asked by several things at once. When a secret
 * chat appears, the chat list wants its key published, the open thread wants a
 * session, and the encrypted-chat strip wants a safety number — all in the same
 * render, each through this function. Generating a key is asynchronous, so every
 * one of them found the keyring empty and made its OWN pair: five pairs for one
 * new chat in a development build, the last one written winning the keyring.
 *
 * Each caller then carried on with the pair it had made. The server was sent
 * one key and then another; the verification sheet drew a safety number from a
 * pair that no longer existed anywhere, so two people comparing numbers were
 * shown "these do not match — this chat may be intercepted" about a chat with
 * nothing wrong with it; and if the publishes landed out of order, the device
 * kept one key while everyone else was told the other, which is a chat that
 * can never be read again.
 *
 * So there is one generation per chat, and everybody who asks while it is in
 * flight gets that one.
 */
const pendingKeyPairs = new Map<string, Promise<SecretKeyPair>>();

/** The name two tabs of the same profile agree on before touching the keyring. */
const KEYRING_LOCK = "matchat.secretChatKeys";

/**
 * Run `task` while no other tab of this profile is inside one.
 *
 * The map above only covers one page. Two tabs share the keyring and the device
 * id, and they hear about a new secret chat at the same moment, so the same
 * race exists between them with nothing in memory to settle it. The Web Locks
 * API is exactly this: one holder at a time, across tabs. Browser environments
 * without it fail closed instead of risking different keys or reused ratchet
 * positions across tabs. Non-browser harnesses retain their in-process path.
 */
function withKeyringLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks;
  if (!locks || typeof locks.request !== "function") {
    if (typeof window !== "undefined") throw new Error("Secret chats require a browser with Web Locks support. Update your browser and use a secure HTTPS connection.");
    return task();
  }
  return locks.request(KEYRING_LOCK, task) as Promise<T>;
}

/** Get this device's key pair for a chat, generating one if it does not exist. */
export async function ensureLocalKeyPair(chatId: string): Promise<SecretKeyPair & { isNew: boolean }> {
  const existing = loadKeyring()[chatId];
  if (existing) return { ...existing, isNew: false };

  const inFlight = pendingKeyPairs.get(chatId);
  if (inFlight) return { ...(await inFlight), isNew: false };

  const generation = withKeyringLock(async (): Promise<{ entry: SecretKeyPair; isNew: boolean }> => {
    // Another tab may have made it while this one waited for the lock.
    const fromOtherTab = loadKeyring()[chatId];
    if (fromOtherTab) return { entry: fromOtherTab, isNew: false };

    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error("WebCrypto is unavailable in this browser");
    const pair = (await subtle.generateKey("X25519", true, ["deriveKey", "deriveBits"])) as CryptoKeyPair;
    const pubRaw = await subtle.exportKey("raw", pair.publicKey);
    const privPkcs8 = await subtle.exportKey("pkcs8", pair.privateKey);
    const entry: SecretKeyPair = { priv: bufToB64(privPkcs8), pub: bufToB64(pubRaw), published: false };

    // The keyring is read again HERE, at the moment of writing. The copy from
    // before the awaits is stale: saving it would erase any key written in the
    // meantime — another chat's, generated alongside this one — and that chat
    // would mint a new key on its next visit and show up to the other person as
    // a changed identity.
    const ring = loadKeyring();
    const late = ring[chatId];
    if (late) return { entry: late, isNew: false };
    ring[chatId] = entry;
    saveKeyring(ring);
    return { entry, isNew: true };
  });

  const shared = generation.then((made) => made.entry);
  // Waiters attach their own handlers; this one only keeps a failed generation
  // from being reported as unhandled when nobody else was waiting.
  shared.catch(() => {});
  pendingKeyPairs.set(chatId, shared);
  try {
    const { entry, isNew } = await generation;
    return { ...entry, isNew };
  } finally {
    if (pendingKeyPairs.get(chatId) === shared) pendingKeyPairs.delete(chatId);
  }
}

/**
 * Record that `pub` is on the server — if it is still the key this device holds.
 * A restore can replace the keyring while a publish is in flight, and marking the
 * restored key "published" on the strength of the old one would stop it ever
 * being sent.
 */
function markPublished(chatId: string, pub: string): void {
  const ring = loadKeyring();
  const entry = ring[chatId];
  if (!entry || entry.pub !== pub) return;
  ring[chatId] = { ...entry, published: true };
  saveKeyring(ring);
}

/** Publishes in flight, by chat — the same several callers ask for this too. */
const pendingPublishes = new Map<string, Promise<void>>();

/** Publish this device's public key to the server for a chat (idempotent). */
export function publishSecretKey(chatId: string): Promise<void> {
  const inFlight = pendingPublishes.get(chatId);
  if (inFlight) return inFlight;

  const run = (async () => {
    await ensureLocalKeyPair(chatId);
    // Hold the shared keyring lock through publication. A restore or another
    // tab must not replace the identity while an older publish is in flight.
    await withKeyringLock(async () => {
      const entry = loadKeyring()[chatId];
      if (!entry || entry.published) return;
      const res = await fetch(`/api/secret/${encodeURIComponent(chatId)}/key`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          publicKey: entry.pub,
          deviceId: thisDeviceId(),
          deviceLabel: thisDeviceLabel(),
        }),
      });
      if (!res.ok) throw new Error(`Key publish failed (${res.status})`);
      markPublished(chatId, entry.pub);
    });
  })();

  pendingPublishes.set(chatId, run);
  const done = () => {
    if (pendingPublishes.get(chatId) === run) pendingPublishes.delete(chatId);
  };
  run.then(done, done);
  return run;
}

/**
 * Push this device's current label to the server for every secret chat it holds a
 * key for.
 *
 * The label lives in a per-chat row, because a key pair is per chat and per
 * device — so "rename my laptop" is not one write, it is one per chat. Leaving the
 * others stale would be worse than useless: the other person would see "Kitchen
 * laptop" in one chat and "Chrome on Linux" in another, for the same machine, and
 * have no way to know they are the same thing.
 *
 * Chats that fail are reported, not silently dropped — a rename that half-applied
 * and claimed success is exactly the kind of thing that erodes trust in the
 * verification screen.
 */
export async function republishSecretKeyLabel(): Promise<{ ok: number; failed: string[] }> {
  return withKeyringLock(async () => {
    const label = thisDeviceLabel();
    const deviceId = thisDeviceId();
    const failed: string[] = [];
    let ok = 0;
    for (const [chatId, pair] of Object.entries(loadKeyring())) {
      try {
        const res = await fetch(`/api/secret/${encodeURIComponent(chatId)}/key`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKey: pair.pub, deviceId, deviceLabel: label }),
        });
        if (res.ok) ok += 1;
        else failed.push(chatId);
      } catch {
        failed.push(chatId);
      }
    }
    return { ok, failed };
  });
}

/** The server's view of a chat's keys: the peer's public key and the number it derives. */
export interface SecretKeyRelay {
  peerPublicKey: string | null;
  /** The safety number derived from the two PUBLISHED keys, null until both exist. */
  fingerprint: SafetyNumber | null;
  keysPublished: number;
  /** Every device the other person has published, each with its own number. */
  devices: Array<{
    deviceId: string;
    deviceLabel: string | null;
    publicKey: string;
    digits: string;
    groups: string[];
  }>;
  myDeviceId: string | null;
  peerDeviceId: string | null;
}

/**
 * Read the key relay.
 *
 * One request carries both the counterpart's public key and the server's
 * derivation of the safety number, so verification costs no extra round trip —
 * and so the number shown as "on record" is unambiguously the one the server
 * derived from the keys it is relaying, not a second read that could race it.
 */
export async function fetchSecretKeyRelay(
  chatId: string,
  opts: { peerDeviceId?: string } = {}
): Promise<SecretKeyRelay | null> {
  const qs = opts.peerDeviceId ? `?peerDeviceId=${encodeURIComponent(opts.peerDeviceId)}` : "";
  const res = await fetch(`/api/secret/${encodeURIComponent(chatId)}/key${qs}`, {
    cache: "no-store",
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    peerPublicKey?: string | null;
    fingerprint?: { digits?: string; groups?: string[] } | null;
    keysPublished?: number;
    devices?: Array<{
      deviceId?: string;
      deviceLabel?: string | null;
      publicKey?: string;
      digits?: string;
      groups?: string[];
    }>;
    myDeviceId?: string | null;
    peerDeviceId?: string | null;
  };
  const digits = data.fingerprint?.digits;
  const roster = new Map<string, string>();
  for (const d of data.devices ?? []) {
    if (typeof d.deviceId === "string" && d.publicKey) roster.set(d.deviceId, d.publicKey);
  }
  if (roster.size > 0) peerDevicesCache.set(chatId, roster);
  return {
    peerPublicKey: data.peerPublicKey ?? null,
    fingerprint: digits
      ? {
          version: SAFETY_NUMBER_VERSION,
          digits,
          groups: data.fingerprint?.groups?.length ? data.fingerprint.groups : safetyNumberGroups(digits),
        }
      : null,
    keysPublished: typeof data.keysPublished === "number" ? data.keysPublished : 0,
    // Only devices with a usable key and number are kept: a half-published row
    // in this list would render as a device that cannot be verified.
    devices: (data.devices ?? [])
      .filter((d) => !!d.publicKey && !!d.digits && typeof d.deviceId === "string")
      .map((d) => ({
        deviceId: d.deviceId as string,
        deviceLabel: d.deviceLabel ?? null,
        publicKey: d.publicKey as string,
        digits: d.digits as string,
        groups: d.groups?.length ? d.groups : safetyNumberGroups(d.digits as string),
      })),
    myDeviceId: data.myDeviceId ?? null,
    peerDeviceId: data.peerDeviceId ?? null,
  };
}

/** The other participant's public key, or null when they have not joined yet. */
export async function fetchPeerPublicKey(chatId: string): Promise<string | null> {
  const relay = await fetchSecretKeyRelay(chatId);
  return relay?.peerPublicKey ?? null;
}

// Session state caches. The AES key is derived once per (chat, peer key); the
// peer's public key is remembered in memory so a page of decrypts does not
// re-fetch it per message. Neither is secret, so memory (not localStorage) is
// the right place — and a fresh load re-establishes the session from the
// server's relayed public key, which is the design.
const aesKeyCache = new Map<string, CryptoKey>();
/** Raw ECDH output, so the ratchet can derive several different keys from it. */
const bitsCache = new Map<string, Uint8Array>();
const peerPubCache = new Map<string, string>();
/**
 * When each chat was last found to have NO peer key, so a burst of callers
 * shares one "not yet" instead of asking the server once each.
 *
 * Deliberately short-lived, and deliberately not stored in `peerPubCache`. The
 * absence of a key used to be cached there exactly like a key — for the life of
 * the page. The person who STARTS a secret chat always opens it before the
 * other side has published anything, so their device recorded "no key" on the
 * first look and never looked again: the three-second re-check in
 * useSecretChatSession ran, was answered from the cache, and the screen stayed
 * on "waiting for the other person's key…" long after that person had come
 * online — until a reload, or until the identity check happened to refetch.
 * "Not yet" is an answer with a shelf life; a key is not.
 */
const peerKeyMissAt = new Map<string, number>();
/** Just under the session hook's 3 s re-check, so every re-check really asks. */
const PEER_KEY_MISS_TTL_MS = 2_500;
/**
 * Every device the peer has published, by device id.
 *
 * A v3 envelope carries one copy per recipient device and names the SENDER's
 * device, so the recipient has to map that id back to a public key to find the
 * right chain. Filled by the key relay, which the client already reads.
 */
const peerDevicesCache = new Map<string, Map<string, string>>();
/**
 * The relay read in flight for a chat.
 *
 * Opening a chat asks for the same thing from several places at once: the session
 * wants the peer's key, and every row on the page wants the sender's device and
 * then the session. Unshared, a page of fifty messages is fifty-one identical
 * requests in the same tick. Shared, it is one — whoever asks first makes the
 * read and everybody else waits on it.
 */
const relayReads = new Map<string, Promise<SecretKeyRelay | null>>();

function readRelayShared(chatId: string): Promise<SecretKeyRelay | null> {
  let read = relayReads.get(chatId);
  if (!read) {
    read = fetchSecretKeyRelay(chatId)
      .catch(() => null)
      .then((relay) => {
        // The rows asked for a device and the session is about to ask for the
        // peer's key; it is the same answer, so it is kept for both. Without this
        // the page's one shared read is followed at once by a second one.
        if (relay?.peerPublicKey && !peerPubCache.has(chatId)) {
          peerPubCache.set(chatId, relay.peerPublicKey);
          peerKeyMissAt.delete(chatId);
        }
        return relay;
      })
      .finally(() => {
        relayReads.delete(chatId);
      });
    relayReads.set(chatId, read);
  }
  return read;
}
/**
 * When a device id was last looked for and not found. A page of fifty messages
 * naming a device the relay does not list costs one request, not fifty, and a
 * device that publishes a moment later is found on the next poll.
 */
const deviceMissAt = new Map<string, number>();
const DEVICE_MISS_TTL_MS = 5_000;

/**
 * The public key of one of the peer's devices, reading the relay if this device
 * has not heard of it.
 *
 * This used to be a bare lookup in `peerDevicesCache`, and that cache is only
 * filled by a relay read somebody else happens to have made. Opening a chat
 * starts two things at once — the page of messages and the session — and on a
 * fast server the messages land first: every one of them was "from a device with
 * no known key", failed to open, and was put on screen as the raw envelope.
 * Decrypting must not depend on who wins that race, so the lookup does its own
 * asking — through the shared read above, so a page of rows costs one request.
 */
async function peerDevicePub(chatId: string, deviceId: string): Promise<string | null> {
  const known = peerDevicesCache.get(chatId)?.get(deviceId);
  if (known) return known;
  const missKey = `${chatId}:${deviceId}`;
  const missedAt = deviceMissAt.get(missKey);
  if (missedAt !== undefined && Date.now() - missedAt < DEVICE_MISS_TTL_MS) return null;
  await readRelayShared(chatId);
  const found = peerDevicesCache.get(chatId)?.get(deviceId) ?? null;
  if (found) {
    deviceMissAt.delete(missKey);
  } else {
    // Bounded: a peer chooses the ids in its envelopes, and this must not grow
    // for as long as somebody keeps inventing them.
    if (deviceMissAt.size > 500) deviceMissAt.clear();
    deviceMissAt.set(missKey, Date.now());
  }
  return found;
}

/**
 * The raw X25519 shared secret, cached per (chat, peer key).
 *
 * Held as bytes rather than only as an imported AES key because the ratchet
 * needs to run HKDF over it more than once, with different labels: one output is
 * the session key (files, and version-1 messages), the others are the chain keys
 * that give every message its own key.
 */
async function sessionBits(
  chatId: string,
  pair: { priv: string; pub: string },
  peerPubB64: string
): Promise<Uint8Array> {
  // The cache key has to name BOTH key pairs. Keying it on the peer alone meant
  // that a device which re-keyed kept being handed the session secret derived
  // from the private key it had just thrown away — the peer's new messages then
  // failed to open, and this device's own went out under a key the peer could
  // never compute.
  const cacheKey = `${chatId}:${pair.pub}:${peerPubB64}`;
  const hit = bitsCache.get(cacheKey);
  if (hit) return hit;
  const subtle = globalThis.crypto.subtle;
  const myPriv = await subtle.importKey("pkcs8", b64ToBuf(pair.priv), "X25519", false, [
    "deriveBits",
  ]);
  const peerPub = await subtle.importKey("raw", b64ToBuf(peerPubB64), "X25519", false, []);
  const bits = new Uint8Array(
    await subtle.deriveBits({ name: "X25519", public: peerPub }, myPriv, 256)
  );
  bitsCache.set(cacheKey, bits);
  return bits;
}

/** HKDF-SHA256 → 32 bytes. The only key-derivation step in this module. */
async function hkdfBytes(ikm: Uint8Array, info: string, salt: string): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey("raw", asBytes(ikm), "HKDF", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: enc.encode(salt), info: enc.encode(info) },
      key,
      256
    )
  );
}

/** Import 32 bytes as an AES-256-GCM key. */
async function aesKeyFromBits(bits: Uint8Array): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey("raw", asBytes(bits), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * The chat's long-lived session key.
 *
 * Still the key that seals FILES (each with its own random nonce) and that opens
 * version-1 messages, which is what keeps chats from before the ratchet working.
 * Text now goes through the ratchet below, so this key is no longer the one that
 * sees every message.
 */
async function deriveAesKey(
  chatId: string,
  pair: { priv: string; pub: string },
  peerPubB64: string
): Promise<CryptoKey> {
  const cacheKey = `${chatId}:${pair.pub}:${peerPubB64}`;
  const hit = aesKeyCache.get(cacheKey);
  if (hit) return hit;
  const bits = await sessionBits(chatId, pair, peerPubB64);
  const aes = await aesKeyFromBits(await hkdfBytes(bits, HKDF_INFO, HKDF_SALT));
  aesKeyCache.set(cacheKey, aes);
  return aes;
}

/**
 * Make sure this device can talk to the chat: local key exists and is
 * published, the peer's public key is fetched, and the AES key is derived.
 * Returns "waiting" until the peer has published their key.
 */
export async function establishSecretSession(chatId: string): Promise<"ready" | "waiting"> {
  const pair = await ensureLocalKeyPair(chatId);
  if (!pair.published) {
    await publishSecretKey(chatId).catch(() => {});
  }
  let peerPub = peerPubCache.get(chatId) ?? null;
  if (!peerPub) {
    const missedAt = peerKeyMissAt.get(chatId);
    if (missedAt !== undefined && Date.now() - missedAt < PEER_KEY_MISS_TTL_MS) return "waiting";
    peerPub = (await readRelayShared(chatId))?.peerPublicKey ?? null;
    if (!peerPub) {
      peerKeyMissAt.set(chatId, Date.now());
      return "waiting";
    }
    peerKeyMissAt.delete(chatId);
    peerPubCache.set(chatId, peerPub);
  }
  await deriveAesKey(chatId, pair, peerPub);
  return "ready";
}

/** Invalidate the cached peer key/session so the next use re-fetches (used after a chat list refresh). */
export function invalidateSecretSession(chatId: string): void {
  peerPubCache.delete(chatId);
  peerKeyMissAt.delete(chatId);
}

/**
 * The chat's session key, or null when the peer's half has not arrived.
 *
 * Every encrypt/decrypt path goes through this one door, so "is this chat ready"
 * has a single answer instead of three slightly different ones.
 */
async function sessionKey(chatId: string): Promise<CryptoKey | null> {
  const state = await establishSecretSession(chatId);
  if (state !== "ready") return null;
  const pair = loadKeyring()[chatId];
  const peerPub = peerPubCache.get(chatId);
  if (!pair || !peerPub) return null;
  return deriveAesKey(chatId, pair, peerPub);
}

/**
 * Take the next key off this device's send chain.
 *
 * The index is claimed BEFORE anything is encrypted and the claim is written to
 * storage immediately, so two operations racing in the same tick — a caption and
 * the file it belongs to, say — cannot both take the same key. The key itself is
 * never stored: once the item is sealed, its chain position is gone for good.
 */
// All ratchet records share one localStorage document. Serialize the whole
// read/derive/write operation, including between chats, so a later write cannot
// overwrite a concurrently advanced record. Web Locks coordinate tabs of the
// same browser profile; the promise queue also protects non-browser harnesses.
const RATCHET_LOCK = "matchat.secretRatchet.lock.v1";
let ratchetTail: Promise<void> = Promise.resolve();
function withRatchetLock<T>(task: () => Promise<T>): Promise<T> {
  const run = ratchetTail.then(() => {
    const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks;
    if (locks && typeof locks.request === "function") return locks.request(RATCHET_LOCK, task) as Promise<T>;
    if (typeof window !== "undefined") throw new Error("Secret chats require a browser with Web Locks support. Update your browser and use a secure HTTPS connection.");
    return task();
  });
  ratchetTail = run.then(() => {}, () => {});
  return run;
}

async function claimSendKey(
  chatId: string,
  peerPub?: string
): Promise<{ key: CryptoKey; epoch: string; n: number } | null> {
  return withRatchetLock(async () => {
    // Resolve the local identity inside the same lock as restore. Otherwise a
    // send waiting behind a restore can write a claim for the previous keyring.
    const ctx = await sessionContext(chatId, peerPub);
    if (!ctx) return null;
    const rec = ratchetRecord(chatId, ctx.myPub, ctx.peerPub);
    const chains = chainIdFor(ctx.myPub, ctx.peerPub);
    const n = rec.counter;
    const walked = await chainKeyAt(ctx.bits, chains.send, rec.epoch, rec.send ? [rec.send] : [], n);
    if (!walked) return null;
    rec.counter = n + 1;
    rec.send = { i: n, ck: bufToB64(walked.ck) };
    // Never emit ciphertext if the claim could not be durably recorded. A
    // subsequent send would otherwise reuse the same position and message key.
    persistRatchet(chatId, rec, true);
    return { key: await messageKeyFrom(walked.ck), epoch: rec.epoch, n };
  });
}

/**
 * Encrypt a plaintext message body for a chat. Throws while the peer's key is
 * still missing, so the composer can refuse to send instead of sending garbage.
 */
/**
 * Seal a message for a chat.
 *
 * Dispatches on what this device holds rather than on a flag the caller has to
 * remember to pass: a chat with a group key is a secret GROUP and is sealed under
 * that key, anything else is a 1:1 secret chat and is sealed per device. One
 * funnel means the composer, the retry path and the tests cannot disagree about
 * which encryption a chat uses.
 *
 * The group module is imported lazily because it imports this one; a static cycle
 * between two modules that only call each other at runtime would work, but it
 * would also be the kind of thing that breaks on a bundler upgrade.
 */
export async function encryptSecretText(
  chatId: string,
  plaintext: string,
  kind: "direct" | "group" = "direct"
): Promise<string> {
  const { currentGroupKey, encryptGroupText } = await import("./secret-group");
  if (currentGroupKey(chatId)) return encryptGroupText(chatId, plaintext);
  if (kind === "group") {
    /*
     * A group with no key on this device cannot be sent into, and saying "the
     * other person has not shared a key" would be wrong twice over: there is no
     * single other person, and the fix is not for them to do anything. The honest
     * causes are that this device joined before the key reached it, or it was
     * cleared — and both resolve by reopening the chat, not by waiting on anybody.
     */
    throw new Error("This group has no encryption key on this device yet — reopen the chat and try again");
  }
  return encryptPairwiseSecretText(chatId, plaintext);
}

/**
 * Seal a message again after the server refused it for missing a device.
 *
 * The list of the other person's devices is read once and then trusted for as
 * long as the page lives, which is fine until they open the chat somewhere new.
 * The server holds the current list and refuses an envelope that leaves a device
 * out (`secret_devices_changed`); this is the other half — forget what this
 * device believed, read the relay, and seal for what is actually there.
 *
 * Refreshing the peer key also affects subsequent file encryption. It cannot
 * re-encrypt an attachment already uploaded with the old session key; file
 * delivery across device changes remains a separate limitation.
 */
export async function resealSecretText(chatId: string, plaintext: string): Promise<string> {
  // Forgetting the peer key is what makes establishSecretSession read the relay
  // again, and that read replaces the device list. The list itself is left in
  // place until then: if the read fails there is still something to fall back on
  // the next time, rather than a chat that has forgotten everybody.
  invalidateSecretSession(chatId);
  if ((await establishSecretSession(chatId)) !== "ready") {
    throw new Error("Couldn't re-check the other person's devices. Check your connection and send again.");
  }
  return encryptSecretText(chatId, plaintext);
}

/**
 * The 1:1 path: one copy per device the other person has.
 *
 * Exported separately because group-key distribution uses it directly — routing
 * that through the dispatcher above would find the group key it just stored and
 * seal the key with itself.
 */
export async function encryptPairwiseSecretText(
  chatId: string,
  plaintext: string
): Promise<string> {
  // The device list is filled by the relay read that establishing the session
  // makes, so the session comes first. Looked at the other way round, a first
  // send in a chat nobody had opened on this page found no list, fell through to
  // the single-copy envelope below, and went out sealed for ONE of the other
  // person's devices — a downgrade no check can see, because a single-copy
  // envelope has no device list to be held to.
  if ((await establishSecretSession(chatId)) !== "ready") {
    throw new Error("The other person has not shared a key yet");
  }
  const roster = peerDevicesCache.get(chatId);
  const body = enc.encode(plaintext);

  /*
   * One copy per device the other person has.
   *
   * The copies cannot share a ciphertext: each pair of devices has its own
   * ratchet, so the key that opens their phone's copy is a different key from
   * their laptop's, at a different position in a different chain. Sealing once for
   * both would mean both devices deriving the same key, which is precisely what
   * per-device identities exist to prevent.
   *
   * Devices are claimed in a stable order (sorted by id) so the ratchet
   * positions are claimed in a stable order. If a device cannot be claimed,
   * fail the send instead of creating a message that device cannot read.
   */
  if (roster && roster.size > 0) {
    const per: Record<string, { e: string; n: number; iv: string; ct: string }> = {};
    for (const deviceId of [...roster.keys()].sort()) {
      const peerPub = roster.get(deviceId);
      if (!peerPub) throw new Error("A recipient device has no encryption key. Reopen the chat and try again.");
      const claimed = await claimSendKey(chatId, peerPub);
      if (!claimed) throw new Error("Could not encrypt for every recipient device. Reopen the chat and try again.");
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const ct = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
        claimed.key,
        body
      );
      per[deviceId] = {
        e: claimed.epoch,
        n: claimed.n,
        iv: bufToB64(iv),
        ct: bufToB64(ct),
      };
    }
    if (Object.keys(per).length > 0) {
      return JSON.stringify({ v: 3, d: thisDeviceId(), per });
    }
  }

  // No device roster — a peer on a client that predates devices, or a chat whose
  // relay has not been read yet. Falls back to the single-copy envelope, which
  // every client can still open.
  const claimed = await claimSendKey(chatId);
  if (!claimed) throw new Error("The other person has not shared a key yet");
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
    claimed.key,
    body
  );
  return JSON.stringify({ v: 2, e: claimed.epoch, n: claimed.n, iv: bufToB64(iv), ct: bufToB64(ct) });
}

/**
 * The key an envelope was sealed with.
 *
 * Version 1 used the chat's single session key. Version 2 names a position in
 * the sender's chain, which is walked from the newest checkpoint this device
 * holds for that epoch — so an out-of-order delivery costs a few HKDF steps
 * rather than failing, a re-opened message costs nothing (its key is cached),
 * and a position this device has never seen is derived from the chain seed.
 */
async function messageKeyFor(
  chatId: string,
  envelope: SecretEnvelope,
  entry?: { e: string; n: number },
  senderDeviceId?: string
): Promise<CryptoKey | null> {
  /*
   * A v3 envelope names the device that SENT it, and the chain is per device
   * pair, so the sender's public key has to be looked up before any key can be
   * derived. Without that lookup the recipient would walk the chain of whichever
   * device published last and get the wrong key — which fails closed, but for the
   * wrong reason and on every message from their other devices.
   */
  const senderPub = senderDeviceId ? await peerDevicePub(chatId, senderDeviceId) : null;
  if (senderDeviceId && !senderPub) return null;

  const ctx = await sessionContext(chatId, senderPub ?? undefined);
  if (!ctx) return null;

  // v3 always arrives with an explicit entry, so the fallback only ever applies
  // to a v2 envelope. Written as a positive check on 3 rather than a negative one
  // on 1 because the v1|v2 arm of the union does not narrow on a single member.
  if (envelope.v === 3) {
    if (!entry) return null;
    return chainKeyForReceive(chatId, ctx, entry.e, entry.n);
  }

  if (typeof envelope.e !== "string" || typeof envelope.n !== "number") {
    // A chat from before the ratchet: one key for the whole history, and it has
    // to keep opening or those messages are lost.
    const mine = loadKeyring()[chatId];
    return mine ? deriveAesKey(chatId, mine, ctx.peerPub) : null;
  }

  return chainKeyForReceive(chatId, ctx, envelope.e, envelope.n);
}

/**
 * The key for one position on the chain this device RECEIVES on.
 *
 * Shared by messages and files: a file's marker names a position the same way an
 * envelope does, and both are answered from the same checkpoints, the same cache
 * and the same walk.
 */
async function chainKeyForReceive(
  chatId: string,
  ctx: { bits: Uint8Array; myPub: string; peerPub: string },
  epoch: string,
  n: number
): Promise<CryptoKey | null> {
  const chains = chainIdFor(ctx.myPub, ctx.peerPub);
  const cacheKey = `${chatId}:${ctx.myPub}:${ctx.peerPub}:${chains.recv}:${epoch}:${n}`;
  const cached = messageKeyCache.get(cacheKey);
  if (cached) return cached;

  return withRatchetLock(async () => {
    const existing = messageKeyCache.get(cacheKey);
    if (existing) return existing;
    const rec = ratchetRecord(chatId, ctx.myPub, ctx.peerPub);
    const walked = await chainKeyAt(ctx.bits, chains.recv, epoch, rec.recv[epoch] ?? [], n);
    if (!walked) return null;
    rec.recv[epoch] = walked.checkpoints;
    persistRatchet(chatId, rec);

    const key = await messageKeyFrom(walked.ck);
    messageKeyCache.set(cacheKey, key);
    if (messageKeyCache.size > MESSAGE_KEY_CACHE_LIMIT) {
      const oldest = messageKeyCache.keys().next().value;
      if (oldest) messageKeyCache.delete(oldest);
    }
    return key;
  });
}

/** Where each of this device's own send chains has been walked to, in memory only. */
const ownSendCheckpoints = new Map<string, ChainCheckpoint[]>();
/** One walk per chain at a time, so a page of rows steps along it instead of restarting. */
const ownSendWalks = new Map<string, Promise<void>>();
const OWN_SEND_CHAINS_LIMIT = 200;

/**
 * The key this device sealed one of ITS OWN messages with.
 *
 * A message is sealed once per device the other person has, and never for the
 * device that wrote it. The sender therefore has no copy addressed to it — and
 * until this existed it could not read its own messages at all: the words were
 * on screen for as long as the optimistic row lasted, and the moment the server's
 * row replaced it (or the page was reloaded) the bubble turned into the raw
 * envelope. Nothing was lost on the wire; the sender had simply never been given
 * a way back in.
 *
 * The way back is the one the recipient uses, pointed at the other chain. Both
 * chains start from the session secret, which this device holds for as long as it
 * holds its key pair, and the envelope names the epoch and the position. So the
 * key for a copy sealed for one of their devices is derivable here from
 * (my key pair, that device's public key, epoch, position) — exactly what
 * `claimSendKey` computed when the message was written.
 *
 * Nothing extra is written to storage for this: the walk is redone from the
 * session secret after a reload, and its checkpoints live in memory. It does make
 * one thing plain that the ratchet's own notes now say outright — dropping a
 * chain key never put a sent message out of this device's reach, because the
 * secret that seeds the chain is kept.
 */
async function ownSendKey(
  chatId: string,
  peerPub: string,
  epoch: string,
  n: number
): Promise<CryptoKey | null> {
  if (!Number.isInteger(n) || n < 0) return null;
  const ctx = await sessionContext(chatId, peerPub);
  if (!ctx) return null;
  const chain = `${chatId}:${ctx.myPub}:${ctx.peerPub}:${epoch}`;
  const cacheKey = `${chain}:sent:${n}`;
  const cached = messageKeyCache.get(cacheKey);
  if (cached) return cached;

  const chains = chainIdFor(ctx.myPub, ctx.peerPub);
  const turn = (ownSendWalks.get(chain) ?? Promise.resolve()).then(async () => {
    const walked = await chainKeyAt(ctx.bits, chains.send, epoch, ownSendCheckpoints.get(chain) ?? [], n);
    if (!walked) return null;
    if (!ownSendCheckpoints.has(chain) && ownSendCheckpoints.size >= OWN_SEND_CHAINS_LIMIT) {
      const oldest = ownSendCheckpoints.keys().next().value;
      if (oldest) ownSendCheckpoints.delete(oldest);
    }
    ownSendCheckpoints.set(chain, walked.checkpoints);
    return messageKeyFrom(walked.ck);
  });
  const settled = turn.then(
    () => {},
    () => {}
  );
  ownSendWalks.set(chain, settled);
  void settled.then(() => {
    if (ownSendWalks.get(chain) === settled) ownSendWalks.delete(chain);
  });

  const key = await turn.catch(() => null);
  if (!key) return null;
  messageKeyCache.set(cacheKey, key);
  if (messageKeyCache.size > MESSAGE_KEY_CACHE_LIMIT) {
    const oldest = messageKeyCache.keys().next().value;
    if (oldest) messageKeyCache.delete(oldest);
  }
  return key;
}

/** AES-GCM open against this chat, or null when it does not authenticate. */
async function openSealed(chatId: string, key: CryptoKey, iv: string, ct: string): Promise<string | null> {
  try {
    return dec.decode(
      await globalThis.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBuf(iv), additionalData: enc.encode(chatId) },
        key,
        b64ToBuf(ct)
      )
    );
  } catch {
    return null;
  }
}

/**
 * Open a v3 envelope this device wrote, through any one of the copies it made.
 *
 * Every copy holds the same words, so the first that opens is the answer. A copy
 * can fail to open for honest reasons — that device of theirs has re-keyed since,
 * or is no longer listed — which is why the others are tried rather than the
 * first one trusted.
 */
async function openOwnEnvelope(
  chatId: string,
  per: Record<string, { e: string; n: number; iv: string; ct: string }>
): Promise<string | null> {
  for (const deviceId of Object.keys(per).sort()) {
    const copy = per[deviceId];
    const peerPub = await peerDevicePub(chatId, deviceId);
    if (!peerPub) continue;
    const key = await ownSendKey(chatId, peerPub, copy.e, copy.n);
    if (!key) continue;
    const plain = await openSealed(chatId, key, copy.iv, copy.ct);
    if (plain != null) return plain;
  }
  return null;
}

/**
 * Decrypt one envelope. Returns null when the key is not available (the peer
 * has not published theirs, or this device no longer holds the pair the message
 * was sealed for) or the ciphertext does not authenticate. Both are shown as a
 * locked placeholder — see `secretLocked` on the row — because a failed
 * authentication is indistinguishable from "not for me" and must not be retried
 * loudly.
 */
export async function decryptSecretContent(chatId: string, content: string): Promise<string | null> {
  // A group message is a different shape (`gv`, not `v`) and a different key, so
  // it is recognised before the pairwise parse rather than after a failed one.
  if (content.startsWith("{") && /"gv"\s*:/.test(content.slice(0, 40))) {
    const { decryptGroupContent } = await import("./secret-group");
    return decryptGroupContent(chatId, content);
  }

  const envelope = parseSecretEnvelope(content);
  if (!envelope) return null;

  // One copy per recipient device: take this device's, and only this device's.
  // A copy addressed to their laptop is not readable here and must not be tried —
  // it is a different key on a different chain, and "try them all" would be a
  // device happily opening mail addressed to somebody else.
  let iv: string;
  let ct: string;
  let entry: { e: string; n: number } | undefined;
  let senderDeviceId: string | undefined;
  if (envelope.v === 3) {
    const mine = envelope.per[thisDeviceId()];
    if (!mine) {
      // No copy for this device. If this device is the one that WROTE it, that
      // is expected — a message is never sealed for its own author — and it is
      // read back through the copies it made for the other side.
      return envelope.d === thisDeviceId() ? openOwnEnvelope(chatId, envelope.per) : null;
    }
    iv = mine.iv;
    ct = mine.ct;
    entry = { e: mine.e, n: mine.n };
    senderDeviceId = envelope.d;
  } else {
    iv = envelope.iv;
    ct = envelope.ct;
  }

  const key = await messageKeyFor(chatId, envelope, entry, senderDeviceId);
  const plain = key ? await openSealed(chatId, key, iv, ct) : null;
  if (plain != null) return plain;

  /*
   * A v2 envelope does not say who wrote it, so "it did not open on the receive
   * chain" has two readings: it is not for this device, or this device sent it.
   * The second is answered the same way as above — on the send chain, with the
   * chat's one peer key, which is all a chat from before devices ever had.
   */
  if (envelope.v === 2 && typeof envelope.e === "string" && typeof envelope.n === "number") {
    const peerPub = peerPubCache.get(chatId);
    const own = peerPub ? await ownSendKey(chatId, peerPub, envelope.e, envelope.n) : null;
    return own ? openSealed(chatId, own, iv, ct) : null;
  }
  return null;
}

export interface SecretMessageRowLike {
  content: string | null;
  replyTo?: { content?: string | null; secretLocked?: boolean } | null;
  /**
   * Set when the row is an envelope this device could not open. The content is
   * blanked at the same time: an envelope is a wall of base64 that means nothing
   * to a person, and every renderer that prints `content` — the bubble, a quote,
   * the pinned banner, "copy text" — would otherwise print it.
   */
  secretLocked?: boolean;
  /**
   * Set when the row turned out to be a group key rather than something a person
   * wrote. The key is absorbed on the way through, and the row carries this so the
   * list can drop it — nobody sent a message, so nothing should appear.
   */
  secretKeyMessage?: boolean;
}

/**
 * Decrypt every decodable content field on a row, in place (returns a copy).
 *
 * Runs on the client data layer so the React cache holds plaintext and every
 * renderer — the bubble, the reply quote, the pinned banner — reads it without
 * knowing encryption exists. Rows that are not secret envelopes pass through
 * untouched, so this is safe to call unconditionally.
 */
/**
 * Is this stored content something this client has to decrypt?
 *
 * A group message is a different shape (`gv`, not `v`) and is NOT a secret
 * envelope, so gating the row path on isSecretEnvelope alone left group messages
 * arriving as raw JSON in the bubble — the one path every renderer actually reads
 * from, which is why it mattered.
 */
function looksEncrypted(content: string): boolean {
  if (content.length < 24 || content[0] !== "{") return false;
  if (isSecretEnvelope(content)) return true;
  return /"gv"\s*:/.test(content.slice(0, 40));
}

export async function decryptSecretRow<T extends SecretMessageRowLike>(chatId: string, row: T): Promise<T> {
  if (!row) return row;
  const bodyEncrypted = row.content != null && looksEncrypted(row.content);
  const replyEncrypted = row.replyTo?.content != null && looksEncrypted(row.replyTo.content);
  if (!bodyEncrypted && !replyEncrypted) return row;
  const plain = bodyEncrypted ? await decryptSecretContent(chatId, row.content!) : null;
  const next: T = { ...row };
  if (bodyEncrypted) {
    if (plain != null) {
      next.content = plain;
    } else {
      next.content = null;
      next.secretLocked = true;
    }
  }

  /*
   * A group key arrives as an ordinary secret message, so this is the only place
   * it can be recognised: the envelope is pairwise, and only once it is open is it
   * knowable that the payload was a key.
   *
   * Without this, nobody but the person who created the group ever holds a group
   * key, and every other member sees a locked chat with no explanation — the
   * rotation would be distributed and silently dropped on arrival.
   *
   * Absorbed here rather than by openGroupKeyMessage, which would decrypt a second
   * time and advance the ratchet twice for one message.
   */
  if (plain != null) {
    const { absorbGroupKey, isGroupKeyPayload } = await import("./secret-group");
    if (isGroupKeyPayload(plain)) {
      absorbGroupKey(chatId, plain);
      next.secretKeyMessage = true;
      // Blank the payload: it contains key material, and a renderer that shows
      // unknown content should never have the chance to show this.
      next.content = null;
      return next;
    }
  }
  if (row.replyTo && row.replyTo.content != null && looksEncrypted(row.replyTo.content)) {
    const replyPlain = await decryptSecretContent(chatId, row.replyTo.content);
    next.replyTo =
      replyPlain != null
        ? { ...row.replyTo, content: replyPlain }
        : { ...row.replyTo, content: null, secretLocked: true };
  }
  return next;
}

export async function decryptSecretRows<T extends SecretMessageRowLike>(chatId: string, rows: readonly T[]): Promise<T[]> {
  return Promise.all(rows.map((r) => decryptSecretRow(chatId, r)));
}

// ── Identity verification (safety numbers) ───────────────────────────────────
// Encryption stops the network from reading a chat; it cannot tell you WHO is on
// the other end, because the server relays the public keys and could relay its
// own. That gap is closed by comparing a number both sides derive from the keys
// they hold — see lib/secret-fingerprint.ts for the derivation and for exactly
// what a match does and does not prove.
//
// What lives here is the device's side of that: derive the number from THIS
// keyring, read the number the server derived from the keys it published, and
// remember what the user has already trusted. The pinned record is the part that
// survives a reload, and the part that turns "the key changed" from a silent
// event into a visible one.

const VERIFY_KEY = "matchat.secretVerify.v1";

/** What the user trusted, and when. Kept per chat, on this device only. */
export interface SecretVerificationRecord {
  /** The 60-digit number this device was showing at the moment it was trusted. */
  fingerprint: string;
  /** The counterpart's public key in force at that moment. */
  peerPublicKey: string;
  /** ISO timestamp, for the "verified on …" line in the UI. */
  trustedAt: string;
}

/**
 * Storage key for one pin.
 *
 * Keyed by chat AND peer device, because a pin is a statement about a specific
 * key pair: "I compared this device's number". Keying it by chat alone would make
 * trusting their phone silently mark their laptop trusted too, and a laptop the
 * user never saw a number for is exactly the one that should still be asking.
 */
function pinKey(chatId: string, peerDeviceId: string | null): string {
  return `${chatId}\u0000${peerDeviceId ?? ""}`;
}

function loadVerifications(): Record<string, SecretVerificationRecord> {
  const raw = storage()?.getItem(VERIFY_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, SecretVerificationRecord>;
    const out: Record<string, SecretVerificationRecord> = {};
    for (const [chatId, rec] of Object.entries(parsed)) {
      if (rec && typeof rec.fingerprint === "string" && typeof rec.peerPublicKey === "string") {
        out[chatId] = {
          fingerprint: rec.fingerprint,
          peerPublicKey: rec.peerPublicKey,
          trustedAt: typeof rec.trustedAt === "string" ? rec.trustedAt : new Date().toISOString(),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** What this device has already trusted for a chat, or null if it never did. */
export function readSecretVerification(
  chatId: string,
  peerDeviceId: string | null = null
): SecretVerificationRecord | null {
  const all = loadVerifications();
  const pinned = all[pinKey(chatId, peerDeviceId)];
  if (pinned) return pinned;
  /*
   * A pin written before devices existed lives under the bare chat id. It is
   * honoured only for a key with no device id, which is what those rows carry —
   * so an existing verified chat stays verified after the upgrade, and a pin is
   * never stretched to cover a device that did not exist when it was made.
   */
  if (peerDeviceId === "" || peerDeviceId === null) return all[chatId] ?? null;
  return null;
}

/** This device's own public key for a chat (generating one if needed). */
export async function localPublicKey(chatId: string): Promise<string> {
  return (await ensureLocalKeyPair(chatId)).pub;
}

/**
 * The whole verification picture for a chat, in one call.
 *
 * Two numbers are produced and then compared:
 *
 *   • `mine`    — derived HERE, from this device's own public key and the peer
 *                 key it is actually using. Nothing but this keyring can produce
 *                 it, which is why it is the half the user should read aloud.
 *   • `relayed` — derived by the server from the two keys it has published for
 *                 the chat. Under honest conditions the two are identical; a
 *                 difference means the key material this device holds is not the
 *                 pair the chat is recorded as using (a fresh device that has
 *                 not published yet, a key swapped in transit, a re-publish that
 *                 landed between reads). It does NOT by itself prove interception
 *                 — only an out-of-band comparison does — but it is never a
 *                 difference worth hiding.
 *
 * `changed` is the pinning check: true when a number the user already trusted is
 * no longer the number this device derives. That is the case that matters most,
 * because it is the one where the user has already made a decision and the ground
 * has since moved.
 */
export interface SecretIdentityCheck {
  /** "waiting" until both keys exist, then whether the two halves agree. */
  state: "waiting" | "match" | "mismatch";
  /**
   * The number the user trusted here is still the number — and the chat's
   * recorded keys still produce it. Both, because a pin that survives a
   * disagreement is a green tick drawn over an interception warning.
   */
  verified: boolean;
  /** A previously trusted number no longer matches — the chat needs re-verifying. */
  changed: boolean;
  mine: SafetyNumber | null;
  relayed: SafetyNumber | null;
  trusted: SecretVerificationRecord | null;
  peerPublicKey: string | null;
  /** Which of their devices this check describes. */
  peerDeviceId: string | null;
  /** Every device they have published, each with its own number to compare. */
  devices: Array<{
    deviceId: string;
    deviceLabel: string | null;
    publicKey: string;
    digits: string;
    groups: string[];
  }>;
}

export async function verifySecretIdentity(
  chatId: string,
  peerDeviceId?: string
): Promise<SecretIdentityCheck> {
  const pair = await ensureLocalKeyPair(chatId);
  if (!pair.published) await publishSecretKey(chatId).catch(() => {});

  const relay = await fetchSecretKeyRelay(chatId, {
    ...(peerDeviceId ? { peerDeviceId } : {}),
  }).catch(() => null);
  // Which device we are talking about: the one asked for, else the one the relay
  // says is current, else no device at all (nothing published yet).
  const resolvedDeviceId = peerDeviceId ?? relay?.peerDeviceId ?? null;
  const peerPublicKey =
    (resolvedDeviceId
      ? relay?.devices.find((d) => d.deviceId === resolvedDeviceId)?.publicKey
      : undefined) ??
    relay?.peerPublicKey ??
    null;
  if (peerPublicKey && !peerDeviceId) peerPubCache.set(chatId, peerPublicKey);

  const mine = peerPublicKey ? await computeSafetyNumber(chatId, [pair.pub, peerPublicKey]) : null;
  const relayed = relay?.fingerprint ?? null;
  const trusted = readSecretVerification(chatId, resolvedDeviceId);

  const state: SecretIdentityCheck["state"] =
    mine && relayed ? (safetyNumbersEqual(mine.digits, relayed.digits) ? "match" : "mismatch") : "waiting";
  // "Verified" is a claim about the whole picture, so it needs both agreements:
  // the number still being the one the user compared, AND the chat's recorded
  // keys still producing it. A pin that outlives a disagreement would let the
  // banner read "Verified" over the top of an interception warning.
  const verified =
    state === "match" && !!mine && !!trusted && safetyNumbersEqual(mine.digits, trusted.fingerprint);
  const changed = !!mine && !!trusted && !safetyNumbersEqual(mine.digits, trusted.fingerprint);

  return {
    state,
    verified,
    changed,
    mine,
    relayed,
    trusted,
    peerPublicKey,
    peerDeviceId: resolvedDeviceId,
    devices: relay?.devices ?? [],
  };
}

/**
 * Pin the number this device is currently showing.
 *
 * The user presses this only after comparing the digits out of band, so the
 * record is a promise: "these keys are the ones I checked". From then on any
 * change is reported as `changed` rather than silently accepted, which is what
 * makes a later key substitution visible on a chat that was already trusted.
 * Returns null when there is no number to trust yet.
 */
export async function trustSecretIdentity(
  chatId: string,
  peerDeviceId?: string
): Promise<SecretVerificationRecord | null> {
  const check = await verifySecretIdentity(chatId, peerDeviceId);
  if (!check.mine || !check.peerPublicKey) return null;
  const record: SecretVerificationRecord = {
    fingerprint: check.mine.digits,
    peerPublicKey: check.peerPublicKey,
    trustedAt: new Date().toISOString(),
  };
  const all = loadVerifications();
  // Stored against the device it describes, so trusting one device leaves the
  // others asking. The bare chat id is dropped at the same time: keeping both
  // would let the legacy pin keep answering for a device that has since changed.
  all[pinKey(chatId, check.peerDeviceId)] = record;
  delete all[chatId];
  storage()?.setItem(VERIFY_KEY, JSON.stringify(all));
  return record;
}

/** Drop a pin — used when the counterpart's key legitimately changes. */
export function untrustSecretIdentity(chatId: string, peerDeviceId?: string | null): void {
  const all = loadVerifications();
  // An explicit device drops only that pin; without one, every pin for the chat
  // goes, which is what "this conversation needs re-verifying" should mean.
  const keys =
    peerDeviceId === undefined
      ? Object.keys(all).filter((k) => k === chatId || k.startsWith(`${chatId}\u0000`))
      : [pinKey(chatId, peerDeviceId)];
  let removed = false;
  for (const k of keys) {
    if (k in all) {
      delete all[k];
      removed = true;
    }
  }
  if (!removed) return;
  storage()?.setItem(VERIFY_KEY, JSON.stringify(all));
}

// ── Symmetric ratchet over the static session key ────────────────────────────
/**
 * Why this is here.
 *
 * Sealing every message under one key makes that key a lifetime secret: hand it
 * over once — an old backup, a debug log, one coerced unlock — and every message
 * ever sent in the chat reads out, past and future. A ratchet makes the damage
 * finite: each message gets its own key, derived from the one before it, and the
 * chain key behind a sent message is not kept in the ratchet record. A message key
 * or a chain key that leaks then exposes only what is still ahead of it.
 *
 * The scheme is a symmetric ratchet — one HKDF chain per direction, split into
 * windows so a position far ahead is still cheap to reach (see chainKeyAt):
 *
 *   WK_0    = HKDF(sessionSecret, "…:chain:<direction>:<epoch>")  coarse chain
 *   WK_j+1  = HKDF(WK_j, "…:step-window")                        one per window
 *   CK_j,0  = HKDF(WK_j, "…:window-seed")                        fine chain
 *   CK_j,k+1 = HKDF(CK_j,k, "…:step")                            one per message
 *   MK_n    = HKDF(CK_j,k, "…:message-key")                      the key itself
 *
 * Direction matters because both parties share one session secret: each side
 * sends on the chain named after whether its own public key sorts before or
 * after the peer's, and receives on the other. One side's send chain is exactly
 * the other's receive chain, so neither direction can borrow the other's keys.
 *
 * Its limits, stated rather than implied:
 *
 *   • It protects against a leaked KEY, not a leaked DEVICE. Every chain starts
 *     from the session secret, the session secret comes from the private key in
 *     this device's keyring, and the keyring is kept for the life of the chat —
 *     it has to be, or a reload could not open the history again. Whoever copies
 *     the keyring can re-derive every key on both chains, past ones included.
 *     This device does exactly that, legitimately, to show its owner the
 *     messages it sent: see ownSendKey.
 *   • This is NOT the Signal double ratchet. There are no asymmetric steps, so
 *     the chain does not heal after a compromise — whoever holds the current
 *     chain key can still follow it forward. What is lost is the past.
 *   • Current attachments use per-file keys and pairwise ratchet wraps; older
 *     markers can still use legacy keys. Device removal or key rotation may make
 *     older files unreadable — see lib/secret-attachment.ts.
 *   • The receive side only walks forward. Window starts are recorded in local
 *     storage as they are passed, so a reload, an out-of-order delivery or a
 *     long absence costs a few dozen derivations rather than one per message.
 *     The one hard refusal left is a position beyond MAX_WINDOW_WALK windows
 *     (~2M messages), which exists so a peer cannot make this device grind.
 *   • Losing local storage costs the ratchet its place. A new key pair is
 *     generated then — a new epoch — which is why the peer is told "identity
 *     changed, verify again" instead of seeing a silent key reuse.
 */
const RATCHET_DOMAIN = "matchat/secret-chat/ratchet/v1";
const RATCHET_STORAGE_KEY = "matchat.secretRatchet.v1";
/**
 * Messages per window.
 *
 * A flat chain can only be walked forwards one step at a time, so reaching
 * position n costs n derivations. That is fine until a device has been away: at
 * ~0.1 ms a step, coming back to a chat that moved 600 messages without you
 * would either fail outright or stall the tab for a second — measured, not
 * guessed. Splitting the chain into windows makes the cost n/W + W instead of n,
 * which is tens of steps for any realistic gap. 256 keeps a same-window walk
 * under ~30 ms and a year of a busy chat under a hundred coarse steps.
 */
const WINDOW_MESSAGES = 256;
/**
 * Refuse to walk more windows than this at once (~2M messages). A peer controls
 * the position in the envelope, so the bound is what stops one message from
 * making this device burn seconds of CPU; the coarse walk is also checkpointed,
 * so it is paid once rather than per message.
 */
const MAX_WINDOW_WALK = 8192;
/** Checkpoints kept per chain. They are one per window now, so this is ~131k messages. */
const MAX_CHECKPOINTS = 512;
/** Message keys held in memory so re-rendering a page does not re-derive them. */
const MESSAGE_KEY_CACHE_LIMIT = 400;

interface ChainCheckpoint {
  /** Message index this key belongs to. */
  i: number;
  /** The key message `i` is one derivation away from. */
  ck: string;
  /**
   * Present only at a window start: the coarse key that seeds this window.
   * Without it the coarse chain cannot be continued from here, and every jump
   * would restart from the beginning.
   */
  wk?: string;
}

interface RatchetRecord {
  /**
   * The key pair this record belongs to. A record for a different pair — this
   * device re-keyed, or the peer did — is discarded rather than continued: the
   * chain seed is derived from a shared secret that no longer exists, and
   * reusing the counter would hand out message keys twice.
   */
  pub: string;
  peerPub: string;
  /** Random per key pair. Travels in the envelope so the peer finds the chain. */
  epoch: string;
  /** The index this device sends next. Advanced before anything is encrypted. */
  counter: number;
  /** Where the send chain got to, so a reload resumes instead of restarting. */
  send: ChainCheckpoint | null;
  /** Receive-chain checkpoints, keyed by the sender's epoch. */
  recv: Record<string, ChainCheckpoint[]>;
}

const messageKeyCache = new Map<string, CryptoKey>();

function randomEpoch(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return bufToB64(bytes);
}

function readRatchetStore(): Record<string, RatchetRecord> {
  const s = storage();
  if (!s) return {};
  try {
    const parsed = JSON.parse(s.getItem(RATCHET_STORAGE_KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, RatchetRecord>) : {};
  } catch {
    return {};
  }
}

function writeRatchetStore(all: Record<string, RatchetRecord>): void {
  try {
    storage()?.setItem(RATCHET_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Receive checkpoints are an optimization; they can be recomputed. Send
    // claims use the required write path and must never ignore this failure.
  }
}

/** One independent record per chat and pair of public keys. Null separators
 * cannot occur in UUID chat ids or base64 keys. Older stores used the chat id
 * alone; a matching legacy record is migrated on the next persisted write. */
function ratchetStoreKey(chatId: string, myPub: string, peerPub: string): string {
  return `${chatId}\u0000${myPub}\u0000${peerPub}`;
}

function ratchetRecord(chatId: string, myPub: string, peerPub: string): RatchetRecord {
  const all = readRatchetStore();
  const rec = all[ratchetStoreKey(chatId, myPub, peerPub)] ?? all[chatId];
  if (
    rec && rec.pub === myPub && rec.peerPub === peerPub &&
    typeof rec.epoch === "string" && Number.isInteger(rec.counter) && rec.counter >= 0 &&
    typeof rec.recv === "object" && rec.recv !== null
  ) return rec;
  return { pub: myPub, peerPub, epoch: randomEpoch(), counter: 0, send: null, recv: {} };
}

function persistRatchet(chatId: string, rec: RatchetRecord, required = false): void {
  const all = readRatchetStore();
  const legacy = all[chatId];
  if (legacy?.pub === rec.pub && legacy.peerPub === rec.peerPub) delete all[chatId];
  all[ratchetStoreKey(chatId, rec.pub, rec.peerPub)] = rec;
  if (required) {
    const store = storage();
    if (!store) throw new Error("Secret chat storage is unavailable");
    store.setItem(RATCHET_STORAGE_KEY, JSON.stringify(all));
  } else {
    writeRatchetStore(all);
  }
}

function b64Bytes(value: string): Uint8Array {
  return new Uint8Array(b64ToBuf(value));
}

/**
 * The chain key for position `target`.
 *
 * Two levels, so reaching a position is cheap no matter how far away it is:
 *
 *   WK_0    = HKDF(sessionSecret, "…:chain:<direction>:<epoch>")   coarse chain
 *   WK_j+1  = HKDF(WK_j, "…:step-window")                          one per window
 *   CK_j,0  = HKDF(WK_j, "…:window-seed")                          fine chain
 *   CK_j,k+1 = HKDF(CK_j,k, "…:step")                              one per message
 *
 * Inside a window the walk is at most WINDOW_MESSAGES steps. Crossing into a
 * window this device has never reached means walking the COARSE chain to it —
 * one derivation per window rather than per message — and every window start
 * passed on the way is recorded, so the jump is paid once.
 *
 * The chains are one-way, but this is not forward secrecy against device
 * compromise: the retained X25519 identity can rederive past chain keys.
 *
 * (The v2 envelope's derivation was refined this way before it shipped anywhere:
 * a flat chain was already written here, and a device that had been away for
 * more than a few hundred messages could not open the newest message at all.)
 */
async function chainKeyAt(
  bits: Uint8Array,
  chainId: string,
  epoch: string,
  checkpoints: ChainCheckpoint[],
  target: number
): Promise<{ ck: Uint8Array; checkpoints: ChainCheckpoint[] } | null> {
  const usable = checkpoints
    .filter((c) => Number.isInteger(c.i) && c.i <= target && typeof c.ck === "string")
    .sort((a, b) => a.i - b.i);
  const walked = [...usable];
  const window = Math.floor(target / WINDOW_MESSAGES);

  let index: number;
  let ck: Uint8Array;

  const newest = usable[usable.length - 1];
  if (newest && Math.floor(newest.i / WINDOW_MESSAGES) === window) {
    // Already inside the target's window: a short walk from where we are.
    index = newest.i;
    ck = b64Bytes(newest.ck);
  } else {
    // A window this device has not reached. Take the coarse chain there, from
    // the furthest window start it recorded if it has one.
    if (window > MAX_WINDOW_WALK) return null;
    const seedCp = [...usable].reverse().find((c) => typeof c.wk === "string" && c.i % WINDOW_MESSAGES === 0);
    let j = seedCp ? Math.floor(seedCp.i / WINDOW_MESSAGES) : 0;
    let wk = seedCp?.wk
      ? b64Bytes(seedCp.wk)
      : await hkdfBytes(bits, `${RATCHET_DOMAIN}:chain:${chainId}:${epoch}`, HKDF_SALT);
    while (j < window) {
      wk = await hkdfBytes(wk, `${RATCHET_DOMAIN}:step-window`, HKDF_SALT);
      j += 1;
    }
    index = window * WINDOW_MESSAGES;
    ck = await hkdfBytes(wk, `${RATCHET_DOMAIN}:window-seed`, HKDF_SALT);
    // Remember this window's start — both keys, so the next jump is one step and
    // a message early in this window needs no walk at all.
    const withoutStart = walked.filter((c) => c.i !== index);
    withoutStart.push({ i: index, ck: bufToB64(ck), wk: bufToB64(wk) });
    walked.length = 0;
    walked.push(...withoutStart);
  }

  while (index < target) {
    ck = await hkdfBytes(ck, `${RATCHET_DOMAIN}:step`, HKDF_SALT);
    index += 1;
  }
  const withTarget = walked.filter((c) => c.i !== target);
  withTarget.push({ i: target, ck: bufToB64(ck) });
  return { ck, checkpoints: withTarget.slice(-MAX_CHECKPOINTS) };
}

async function messageKeyFrom(ck: Uint8Array): Promise<CryptoKey> {
  return aesKeyFromBits(await hkdfBytes(ck, `${RATCHET_DOMAIN}:message-key`, HKDF_SALT));
}

/** Everything the ratchet needs from an established session. */
async function sessionContext(
  chatId: string,
  peerPubOverride?: string
): Promise<{ bits: Uint8Array; myPub: string; peerPub: string } | null> {
  if ((await establishSecretSession(chatId)) !== "ready") return null;
  const pair = loadKeyring()[chatId];
  // An explicit key addresses one DEVICE of the peer. Without one, the chat's
  // current peer key is used, which is what a single-device chat has always done.
  const peerPub = peerPubOverride ?? peerPubCache.get(chatId);
  if (!pair || !peerPub) return null;
  const bits = await sessionBits(chatId, pair, peerPub);
  return { bits, myPub: pair.pub, peerPub };
}

/**
 * Which chain this device sends on, and which it receives on.
 *
 * Both sides share one session secret, so the directions have to be told apart
 * by something both can compute. Whose public key sorts first is that something:
 * stable, the same answer on both devices, and it makes one side's send chain
 * the other side's receive chain.
 */
function chainIdFor(myPub: string, peerPub: string): { send: string; recv: string } {
  return myPub < peerPub ? { send: "lo", recv: "hi" } : { send: "hi", recv: "lo" };
}

/** Export the keyring and receive checkpoints. Never treat a backed-up send
 * counter as current: the original device may have sent more since the backup. */
export function exportSecretKeyState(): SecretKeyState {
  const rawKeys = storage()?.getItem(KEYRING_KEY) ?? "{}";
  const rawRatchet = storage()?.getItem(RATCHET_STORAGE_KEY) ?? "{}";
  const asRecord = (raw: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  return { keys: asRecord(rawKeys), ratchet: asRecord(rawRatchet) };
}

/**
 * Restore identities and receive checkpoints, but start NEW send epochs. A
 * backup can be old or restored on more than one device, so resuming its send
 * counter would reuse keys already claimed by the original or another restore.
 * Existing ciphertext names its old epoch and remains independently readable.
 *
 * Serialize with claims/receive writes (and other tabs where Web Locks exist).
 * Store the re-epoched ratchets first: if writing the keyring fails, no new
 * identity is paired with a stale send counter. Storage failures propagate.
 */
export async function importSecretKeyState(state: SecretKeyState): Promise<void> {
  await withRatchetLock(() => withKeyringLock(async () => {
    const store = storage();
    if (!store) throw new Error("This browser has no storage for the keys");
    const restored: Record<string, unknown> = {};
    for (const [chatId, entry] of Object.entries((state.keys ?? {}) as Record<string, unknown>)) {
      restored[chatId] =
        entry && typeof entry === "object" ? { ...(entry as object), published: false } : entry;
    }
    const ratchets: Record<string, unknown> = {};
    for (const [id, entry] of Object.entries(state.ratchet ?? {})) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        ratchets[id] = { ...entry, epoch: randomEpoch(), counter: 0, send: null };
      }
    }
    // Verification is a claim made on this device about its previous keyring;
    // it cannot safely carry over when that keyring is replaced.
    store.removeItem(VERIFY_KEY);
    store.setItem(RATCHET_STORAGE_KEY, JSON.stringify(ratchets));
    store.setItem(KEYRING_KEY, JSON.stringify(restored));
    aesKeyCache.clear();
    bitsCache.clear();
    peerPubCache.clear();
    peerKeyMissAt.clear();
    peerDevicesCache.clear();
    deviceMissAt.clear();
    messageKeyCache.clear();
    ownSendCheckpoints.clear();
  }));
}

/** Forget a chat's ratchet state, coordinating with active ratchet operations. */
export async function invalidateSecretRatchet(chatId: string): Promise<void> {
  await withRatchetLock(async () => {
    const all = readRatchetStore();
    let changed = false;
    for (const key of Object.keys(all)) {
      if (key === chatId || key.startsWith(`${chatId}\u0000`)) {
        delete all[key];
        changed = true;
      }
    }
    if (changed) writeRatchetStore(all);
    for (const key of [...messageKeyCache.keys()]) {
      if (key.startsWith(`${chatId}:`)) messageKeyCache.delete(key);
    }
  });
}

// A backup may be restored in another tab. Cached keys and checkpoints belong
// to the previous local identity; drop them when the shared keyring changes.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== KEYRING_KEY && event.key !== null) return;
    aesKeyCache.clear();
    bitsCache.clear();
    peerPubCache.clear();
    peerKeyMissAt.clear();
    peerDevicesCache.clear();
    deviceMissAt.clear();
    messageKeyCache.clear();
    ownSendCheckpoints.clear();
  });
}

// ── Attachments: the bytes, not just the words ───────────────────────────────
// A secret chat used to refuse files outright, because a file uploaded the
// ordinary way would sit in object storage in the clear. The bytes are now
// sealed with the SAME session key as the text — same AES-256-GCM, same chat-id
// AAD — and only the ciphertext is uploaded, so the storage layer and every
// reader on the server keep working unchanged and seeing nothing.
//
// Each file gets its own random 12-byte IV. That is not a nicety: reusing a
// nonce under one key breaks GCM outright, and a chat that sends the same photo
// twice must not produce the same ciphertext twice.
//
// What is NOT sealed here is the metadata around the file — name, mime type,
// dimensions, size — because the client needs it to lay the bubble out before it
// has downloaded anything. That is a deliberate, documented trade (see
// lib/secret-attachment.ts): a secret chat hides what you sent, not the shape of
// what you sent.

/**
 * Coerce incoming bytes into a view WebCrypto will accept.
 *
 * `BufferSource` is fussy about the buffer BEHIND a view — a Uint8Array over a
 * SharedArrayBuffer is refused — so both entry points take a copy backed by a
 * plain ArrayBuffer. One memcpy on a path that is about to run a cipher over the
 * whole file is noise, and it beats a cast that would only move the problem.
 */
function asBytes(input: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  if (input instanceof Uint8Array) {
    const copy = new Uint8Array(new ArrayBuffer(input.byteLength));
    copy.set(input);
    return copy;
  }
  return new Uint8Array(input);
}

/** A sealed file: its nonce, and the ciphertext (GCM tag appended). */
export interface SecretFileSeal {
  iv: string;
  ciphertext: Uint8Array;
  /** Ratchet epoch and position this file's key came from — both go in the marker. */
  e: string;
  n: number;
  /**
   * Present when the file was sealed for a secret GROUP: the generation of the
   * group key used, and the file's own key wrapped under it. A 1:1 seal has no
   * group field and carries its chain position instead.
   */
  group?: { g: number; iv: string; ct: string };
  /**
   * Present when a 1:1 file was sealed once per recipient device: the sending
   * device, and one wrapped copy of the file's own key per recipient device.
   */
  perDevice?: { d: string; per: Record<string, { e: string; n: number; iv: string; ct: string }> };
}

/**
 * Seal a file's bytes for a secret chat.
 *
 * Throws while the peer's key is missing, exactly like the text path: the upload
 * must not happen at all rather than happen unencrypted.
 */
export async function encryptSecretFile(
  chatId: string,
  bytes: ArrayBuffer | Uint8Array
): Promise<SecretFileSeal> {
  /*
   * A secret GROUP has no pairwise chain to put a file on: the file has to be
   * openable by every member, and each member's chain with the sender is a
   * different chain. So the file gets its own random key, and that key is wrapped
   * with the group key everybody already holds — one wrap, readable by all, and
   * still a fresh key per file so one leaked file key opens one file.
   */
  const { currentGroupKey } = await import("./secret-group");
  const group = currentGroupKey(chatId);
  if (group) {
    const fileKeyBytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const wrapKey = await globalThis.crypto.subtle.importKey(
      "raw",
      asBytes(b64ToBuf(group.key)),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    const wrapIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: wrapIv, additionalData: enc.encode(`${chatId}:${group.g}`) },
      wrapKey,
      fileKeyBytes
    );
    const fileKey = await globalThis.crypto.subtle.importKey(
      "raw",
      fileKeyBytes as Uint8Array<ArrayBuffer>,
      { name: "AES-GCM" },
      false,
      ["encrypt"]
    );
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
      fileKey,
      asBytes(bytes)
    );
    return {
      iv: bufToB64(iv),
      ciphertext: new Uint8Array(ct),
      e: "",
      n: 0,
      group: { g: group.g, iv: bufToB64(wrapIv), ct: bufToB64(wrapped) },
    };
  }

  // Populate the device roster before deciding the attachment format, just as
  // text sends do. Otherwise the first file sent on a fresh page could fall back
  // to a single-device key even when the peer has multiple devices.
  if ((await establishSecretSession(chatId)) !== "ready") {
    throw new Error("The other person has not shared a key yet");
  }
  const plaintextBytes = asBytes(bytes);

  /*
   * 1:1, and the other person has more than one device.
   *
   * The file gets its own random key, and that key is wrapped once per recipient
   * device under that device's own ratchet position. Sealing the file directly
   * under one chain key — what this did before — produced a ciphertext only one of
   * their devices could open, so a person on a phone and a laptop saw the file in
   * one and a tile that never resolved in the other.
   *
   * The wraps cannot be shared, for the same reason the text copies cannot: each
   * pair of devices has its own ratchet, and two devices deriving the same key is
   * exactly what per-device identities exist to prevent.
   */
  const roster = peerDevicesCache.get(chatId);
  if (roster && roster.size > 0) {
    const fileKeyBytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const fileKey = await globalThis.crypto.subtle.importKey(
      "raw",
      fileKeyBytes as Uint8Array<ArrayBuffer>,
      { name: "AES-GCM" },
      false,
      ["encrypt"]
    );
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
      fileKey,
      plaintextBytes
    );

    const per: Record<string, { e: string; n: number; iv: string; ct: string }> = {};
    // Sorted by id, so ratchet positions are reproducible if the upload is retried.
    for (const deviceId of [...roster.keys()].sort()) {
      const peerPub = roster.get(deviceId);
      if (!peerPub) throw new Error("A recipient device has no encryption key. Reopen the chat and try again.");
      const claimed = await claimSendKey(chatId, peerPub);
      if (!claimed) throw new Error("Could not encrypt the file for every recipient device. Reopen the chat and try again.");
      const wrapIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const wrapped = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: wrapIv, additionalData: enc.encode(chatId) },
        claimed.key,
        fileKeyBytes
      );
      per[deviceId] = {
        e: claimed.epoch,
        n: claimed.n,
        iv: bufToB64(wrapIv),
        ct: bufToB64(wrapped),
      };
    }
    if (Object.keys(per).length > 0) {
      return {
        iv: bufToB64(iv),
        ciphertext: new Uint8Array(ct),
        e: "",
        n: 0,
        perDevice: { d: thisDeviceId(), per },
      };
    }
  }

  // A file takes its own place on the same chain as the words, so one leaked key
  // opens one file rather than every file this chat ever sent. The position goes
  // in the marker: the chain only walks forward, so the recipient cannot find the
  // key again without it. Reaches here when the peer has no device roster — an
  // older client, or a relay this device has not read yet.
  const claimed = await claimSendKey(chatId);
  if (!claimed) throw new Error("The other person has not shared a key yet");
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
    claimed.key,
    plaintextBytes
  );
  return {
    iv: bufToB64(iv),
    ciphertext: new Uint8Array(ct),
    e: claimed.epoch,
    n: claimed.n,
  };
}

/**
 * Open a sealed file, or null.
 *
 * Null covers every way this can go wrong — no key yet, a truncated download, a
 * ciphertext that does not authenticate — and the caller renders the same locked
 * tile for all of them. Failing closed is the point: a file whose bytes cannot be
 * authenticated is a file this device must not hand to an <img>, a <video> or a
 * download link, whatever it happens to look like.
 *
 * The length check runs before the cipher rather than trusting it: the envelope
 * says how many bytes were stored, so a short object is a broken download and is
 * refused without spending a decryption on it.
 */
export async function decryptSecretFile(
  chatId: string,
  envelope: SecretAttachmentEnvelope,
  ciphertext: ArrayBuffer | Uint8Array
): Promise<Uint8Array | null> {
  const bytes = asBytes(ciphertext);
  if (bytes.byteLength !== envelope.len) return null;

  // A 1:1 file contains a separate wrapped file key for each recipient device.
  if (envelope.v === 4) {
    if (!envelope.k || !envelope.d) return null;
    const mine = thisDeviceId();
    const own = envelope.d === mine;
    const entries = own
      ? Object.entries(envelope.k).sort(([a], [b]) => a.localeCompare(b))
      : envelope.k[mine] ? [[mine, envelope.k[mine]] as const] : [];
    for (const [recipientId, entry] of entries) {
      try {
        // The author has no copy addressed to itself. It can re-derive the send
        // key for a recipient's copy; a recipient uses only its own copy and the
        // sender's device key. Fetch missing roster entries rather than depending
        // on an unrelated session request winning a race with the file download.
        const peerPub = await peerDevicePub(chatId, own ? recipientId : envelope.d);
        if (!peerPub) continue;
        const ctx = await sessionContext(chatId, peerPub);
        if (!ctx) continue;
        const wrapKey = own
          ? await ownSendKey(chatId, peerPub, entry.e, entry.n)
          : await chainKeyForReceive(chatId, ctx, entry.e, entry.n);
        if (!wrapKey) continue;
        const fileKeyBytes = await globalThis.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64ToBuf(entry.iv), additionalData: enc.encode(chatId) },
          wrapKey,
          asBytes(b64ToBuf(entry.ct))
        );
        const fileKey = await globalThis.crypto.subtle.importKey(
          "raw", fileKeyBytes, { name: "AES-GCM" }, false, ["decrypt"]
        );
        return new Uint8Array(await globalThis.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64ToBuf(envelope.iv), additionalData: enc.encode(chatId) },
          fileKey, bytes
        ));
      } catch {
        // Wrong key, removed device, or corrupt ciphertext. Try another own
        // copy when there is one; never try someone else's copy as recipient.
      }
    }
    return null;
  }

  // A group file: unwrap its own key with the group key of the named generation.
  if (envelope.v === 3) {
    if (!envelope.gk || typeof envelope.g !== "number") return null;
    const { loadGroupKeyGeneration } = await import("./secret-group");
    const generation = loadGroupKeyGeneration(chatId, envelope.g);
    if (!generation) return null;
    try {
      const wrapKey = await globalThis.crypto.subtle.importKey(
        "raw",
        asBytes(b64ToBuf(generation.key)),
        { name: "AES-GCM" },
        false,
        ["decrypt"]
      );
      const fileKeyBytes = await globalThis.crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: b64ToBuf(envelope.gk.iv),
          additionalData: enc.encode(`${chatId}:${envelope.g}`),
        },
        wrapKey,
        asBytes(b64ToBuf(envelope.gk.ct))
      );
      const fileKey = await globalThis.crypto.subtle.importKey(
        "raw",
        new Uint8Array(fileKeyBytes) as Uint8Array<ArrayBuffer>,
        { name: "AES-GCM" },
        false,
        ["decrypt"]
      );
      return new Uint8Array(
        await globalThis.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64ToBuf(envelope.iv), additionalData: enc.encode(chatId) },
          fileKey,
          bytes
        )
      );
    } catch {
      // Not the right generation, or a ciphertext from another chat.
      return null;
    }
  }

  // A marker with a chain position names the key; one without is a file sealed
  // before the chain existed, under the chat's long-lived session key.
  let key: CryptoKey | null;
  if (envelope.e != null && envelope.n != null && envelope.e !== "") {
    const ctx = await sessionContext(chatId);
    key = ctx ? await chainKeyForReceive(chatId, ctx, envelope.e, envelope.n) : null;
  } else {
    key = await sessionKey(chatId);
  }
  if (!key) return null;
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBuf(envelope.iv), additionalData: enc.encode(chatId) },
        key,
        bytes
      )
    );
  } catch {
    return null;
  }
}

/**
 * What a secret chat hands to the upload flow: the sealed file and its marker.
 *
 * Split out from the upload itself so the sealing step can be exercised on its
 * own — it is the step that decides whether object storage holds a photo or
 * noise, and it deserves a test that does not need a storage backend to exist.
 *
 * The sealed file keeps the original NAME and TYPE. Those are metadata, they are
 * not encrypted, and lib/secret-attachment.ts says so out loud; what changes is
 * the bytes, and the length that goes with them.
 */
export interface SecretUploadPayload {
  /** The file to upload: ciphertext, wearing the original name and mime type. */
  file: File;
  /** The marker that tells the server — and the recipient — how to open it. */
  enc: SecretAttachmentEnvelope;
  /** The real mime type; a sniff of random-looking bytes is useless to a player. */
  mimeType: string;
  /** Ciphertext length in bytes (the plaintext length plus the GCM tag). */
  size: number;
}

export async function sealSecretFileForUpload(
  chatId: string,
  file: File
): Promise<SecretUploadPayload> {
  const sealed = await encryptSecretFile(chatId, new Uint8Array(await file.arrayBuffer()));
  const mimeType = file.type || "application/octet-stream";
  return {
    file: new File([sealed.ciphertext as unknown as BlobPart], file.name || "file", { type: mimeType }),
    enc: sealed.group
      ? buildGroupAttachmentEnvelope(sealed.iv, sealed.ciphertext.byteLength, sealed.group.g, {
          iv: sealed.group.iv,
          ct: sealed.group.ct,
        })
      : sealed.perDevice
        ? buildPerDeviceAttachmentEnvelope(
            sealed.iv,
            sealed.ciphertext.byteLength,
            sealed.perDevice.d,
            sealed.perDevice.per
          )
        : buildSecretAttachmentEnvelope(sealed.iv, sealed.ciphertext.byteLength, {
            e: sealed.e,
            n: sealed.n,
          }),
    mimeType,
    size: sealed.ciphertext.byteLength,
  };
}
