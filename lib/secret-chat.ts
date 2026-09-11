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
import { isSecretEnvelope, parseSecretEnvelope } from "./secret-envelope";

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
  storage()?.setItem(KEYRING_KEY, JSON.stringify(ring));
}

/** Get this device's key pair for a chat, generating one if it does not exist. */
export async function ensureLocalKeyPair(chatId: string): Promise<SecretKeyPair & { isNew: boolean }> {
  const ring = loadKeyring();
  const existing = ring[chatId];
  if (existing) return { ...existing, isNew: false };

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is unavailable in this browser");
  const pair = (await subtle.generateKey("X25519", true, ["deriveKey", "deriveBits"])) as CryptoKeyPair;
  const pubRaw = await subtle.exportKey("raw", pair.publicKey);
  const privPkcs8 = await subtle.exportKey("pkcs8", pair.privateKey);
  const entry: SecretKeyPair = { priv: bufToB64(privPkcs8), pub: bufToB64(pubRaw), published: false };
  ring[chatId] = entry;
  saveKeyring(ring);
  return { ...entry, isNew: true };
}

function markPublished(chatId: string): void {
  const ring = loadKeyring();
  const entry = ring[chatId];
  if (!entry) return;
  ring[chatId] = { ...entry, published: true };
  saveKeyring(ring);
}

/** Publish this device's public key to the server for a chat (idempotent). */
export async function publishSecretKey(chatId: string): Promise<void> {
  const { isNew } = await ensureLocalKeyPair(chatId);
  if (!isNew && (loadKeyring()[chatId]?.published ?? false)) return;
  const pub = loadKeyring()[chatId]!.pub;
  const res = await fetch(`/api/secret/${encodeURIComponent(chatId)}/key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: pub }),
  });
  if (!res.ok) throw new Error(`Key publish failed (${res.status})`);
  markPublished(chatId);
}

/** The other participant's public key, or null when they have not joined yet. */
export async function fetchPeerPublicKey(chatId: string): Promise<string | null> {
  const res = await fetch(`/api/secret/${encodeURIComponent(chatId)}/key`, { cache: "no-store" });
  if (!res.ok) return null;
  const data = (await res.json()) as { peerPublicKey?: string | null };
  return data.peerPublicKey ?? null;
}

// Session state caches. The AES key is derived once per (chat, peer key); the
// peer's public key is remembered in memory so a page of decrypts does not
// re-fetch it per message. Neither is secret, so memory (not localStorage) is
// the right place — and a fresh load re-establishes the session from the
// server's relayed public key, which is the design.
const aesKeyCache = new Map<string, CryptoKey>();
const peerPubCache = new Map<string, string | null>();

async function deriveAesKey(chatId: string, privB64: string, peerPubB64: string): Promise<CryptoKey> {
  const cacheKey = `${chatId}:${peerPubB64}`;
  const hit = aesKeyCache.get(cacheKey);
  if (hit) return hit;

  const subtle = globalThis.crypto.subtle;
  const myPriv = await subtle.importKey("pkcs8", b64ToBuf(privB64), "X25519", false, ["deriveBits"]);
  const peerPub = await subtle.importKey("raw", b64ToBuf(peerPubB64), "X25519", false, []);
  const shared = await subtle.deriveBits({ name: "X25519", public: peerPub }, myPriv, 256);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const aes = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(HKDF_SALT), info: enc.encode(HKDF_INFO) },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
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
  let peerPub = peerPubCache.get(chatId);
  if (peerPub === undefined) {
    peerPub = await fetchPeerPublicKey(chatId).catch(() => null);
    peerPubCache.set(chatId, peerPub);
  }
  if (!peerPub) return "waiting";
  await deriveAesKey(chatId, pair.priv, peerPub);
  return "ready";
}

/** Invalidate the cached peer key/session so the next use re-fetches (used after a chat list refresh). */
export function invalidateSecretSession(chatId: string): void {
  peerPubCache.delete(chatId);
}

/**
 * Encrypt a plaintext message body for a chat. Throws while the peer's key is
 * still missing, so the composer can refuse to send instead of sending garbage.
 */
export async function encryptSecretText(chatId: string, plaintext: string): Promise<string> {
  const state = await establishSecretSession(chatId);
  if (state !== "ready") throw new Error("The other person has not shared a key yet");
  const pair = loadKeyring()[chatId];
  if (!pair) throw new Error("No key for this secret chat");
  const peerPub = peerPubCache.get(chatId);
  if (!peerPub) throw new Error("The other person has not shared a key yet");
  const aes = await deriveAesKey(chatId, pair.priv, peerPub);
  const subtle = globalThis.crypto.subtle;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(chatId) },
    aes,
    enc.encode(plaintext)
  );
  return JSON.stringify({ v: 1, iv: bufToB64(iv), ct: bufToB64(ct) });
}

/**
 * Decrypt one envelope. Returns null when the key is not available yet (the
 * peer has not published theirs) or the ciphertext does not authenticate —
 * both render as a locked placeholder, because a failed authentication is
 * indistinguishable from "not for me" and must not be retried loudly.
 */
export async function decryptSecretContent(chatId: string, content: string): Promise<string | null> {
  const envelope = parseSecretEnvelope(content);
  if (!envelope) return null;
  const state = await establishSecretSession(chatId);
  if (state !== "ready") return null;
  const pair = loadKeyring()[chatId];
  const peerPub = peerPubCache.get(chatId);
  if (!pair || !peerPub) return null;
  const aes = await deriveAesKey(chatId, pair.priv, peerPub);
  try {
    return dec.decode(
      await globalThis.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBuf(envelope.iv), additionalData: enc.encode(chatId) },
        aes,
        b64ToBuf(envelope.ct)
      )
    );
  } catch {
    return null;
  }
}

export interface SecretMessageRowLike {
  content: string | null;
  replyTo?: { content?: string | null } | null;
}

/**
 * Decrypt every decodable content field on a row, in place (returns a copy).
 *
 * Runs on the client data layer so the React cache holds plaintext and every
 * renderer — the bubble, the reply quote, the pinned banner — reads it without
 * knowing encryption exists. Rows that are not secret envelopes pass through
 * untouched, so this is safe to call unconditionally.
 */
export async function decryptSecretRow<T extends SecretMessageRowLike>(chatId: string, row: T): Promise<T> {
  if (!row || row.content == null) return row;
  if (!isSecretEnvelope(row.content)) return row;
  const plain = await decryptSecretContent(chatId, row.content);
  const next: T = { ...row };
  if (plain != null) next.content = plain;
  if (row.replyTo && row.replyTo.content != null && isSecretEnvelope(row.replyTo.content)) {
    const replyPlain = await decryptSecretContent(chatId, row.replyTo.content);
    if (replyPlain != null) next.replyTo = { ...row.replyTo, content: replyPlain };
  }
  return next;
}

export async function decryptSecretRows<T extends SecretMessageRowLike>(chatId: string, rows: readonly T[]): Promise<T[]> {
  return Promise.all(rows.map((r) => decryptSecretRow(chatId, r)));
}
