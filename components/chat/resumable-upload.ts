/**
 * Vercel Blob multipart uploads. Only short-lived credentials travel in memory;
 * local storage holds the intent id, upload id and part digests/ETags, not file
 * bytes or bearer tokens. Reselecting the same file within the intent lifetime
 * resumes it; every completed chunk is hashed again before it is reused.
 */
import type { UploadOptions } from "./uploads";

export const RESUMABLE_THRESHOLD = 10 * 1024 * 1024;
const PART_SIZE = 8 * 1024 * 1024;
const PREFIX = "matchat:multipart:v1:";
type Part = { partNumber: number; etag: string; digest: string };
type Session = { version: 1; intentId: string; objectKey: string; uploadId: string; key: string; parts: Part[]; finalizing: boolean; expiresAt: number };
export type MultipartGrant = { intentId: string; objectKey: string; token: string; validUntil: number; intentExpiresAt: number; access: "public" | "private"; protocol?: "client-token" | "presigned"; storeId?: string };
export type MultipartSdk = Pick<typeof import("@vercel/blob/client"), "createMultipartUpload" | "uploadPart" | "completeMultipartUpload">;
type Options = { file: File; grant: MultipartGrant; storageKey: string; opts: UploadOptions;
  refresh: () => Promise<MultipartGrant>; sdk: MultipartSdk; storage: Storage | null };

function cancelError() { const error = new Error("Upload cancelled"); error.name = "AbortError"; return error; }
async function digest(blob: Blob) {
  const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}
export async function resumableStorageKey(file: File, opts: UploadOptions): Promise<string> {
  // Filename and chat metadata are hashed rather than written directly to disk.
  // Completed chunks get independent full digests before reuse, so changing a
  // middle chunk cannot silently combine two different versions of a file.
  const descriptor = JSON.stringify([opts.chatId ?? null, opts.kind ?? "document", opts.store ?? null, file.name, file.size, file.type, file.lastModified]);
  const signature = await digest(new Blob([descriptor, file.slice(0, 65536), file.slice(Math.max(0, file.size - 65536))]));
  return PREFIX + signature;
}
export function readResumable(storage: Storage | null, key: string): Session | null {
  try {
    const value = JSON.parse(storage?.getItem(key) || "null") as Session | null;
    if (!value || value.version !== 1 || typeof value.intentId !== "string" || typeof value.objectKey !== "string" ||
      typeof value.uploadId !== "string" || typeof value.key !== "string" || !Array.isArray(value.parts) ||
      value.parts.length > 512 || typeof value.finalizing !== "boolean" ||
      !value.parts.every((p) => p && Number.isInteger(p.partNumber) && p.partNumber > 0 && p.partNumber <= 512 &&
        typeof p.etag === "string" && p.etag.length > 0 && p.etag.length <= 1024 && /^[a-f0-9]{64}$/.test(p.digest)) ||
      new Set(value.parts.map((p) => p.partNumber)).size !== value.parts.length ||
      !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) return null;
    return value;
  } catch { return null; }
}
/** Remove only this feature's expired metadata, never other application data. */
export function pruneExpiredResumables(storage: Storage | null) {
  if (!storage) return;
  try {
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX) && !readResumable(storage, key)) storage.removeItem(key);
    }
  } catch { /* optional cache */ }
}
/** A completed object may be reused only if every previously uploaded byte matches. */
export async function resumableFileMatches(file: File, session: Session): Promise<boolean> {
  const count = Math.ceil(file.size / PART_SIZE);
  if (session.parts.length !== count) return false;
  const byNumber = new Map(session.parts.map((part) => [part.partNumber, part]));
  if (byNumber.size !== count) return false;
  for (let number = 1; number <= count; number++) {
    const part = byNumber.get(number);
    if (!part || typeof part.digest !== "string" || await digest(file.slice((number - 1) * PART_SIZE, Math.min(number * PART_SIZE, file.size))) !== part.digest) return false;
  }
  return true;
}
export function clearResumable(storage: Storage | null, key: string) { try { storage?.removeItem(key); } catch { /* optional cache */ } }
function save(storage: Storage | null, key: string, session: Session) { try { storage?.setItem(key, JSON.stringify(session)); } catch { /* continue in memory */ } }

/** Abort stalled provider operations without treating a timeout as user cancellation. */
async function withStallGuard<T>(signal: AbortSignal | undefined,
  operation: (signal: AbortSignal, progress: () => void) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout>;
  const progress = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, 60_000);
  };
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  progress();
  try { return await operation(controller.signal, progress); }
  catch (error) {
    if (timedOut && !signal?.aborted) throw new Error("Upload stalled. Select the file again to resume.");
    throw error;
  } finally { clearTimeout(timer!); signal?.removeEventListener("abort", cancel); }
}

/** Save each successful chunk before moving to the next, allowing interruption. */
export async function transferResumable({ file, grant: initialGrant, storageKey, opts, refresh, sdk, storage }: Options): Promise<void> {
  let grant = initialGrant;
  let state = readResumable(storage, storageKey);
  if (state && (state.intentId !== grant.intentId || state.objectKey !== grant.objectKey)) {
    clearResumable(storage, storageKey); state = null;
  }
  const fresh = async () => {
    if (opts.signal?.aborted) throw cancelError();
    if (grant.validUntil - Date.now() < 60_000) grant = await refresh();
    return { token: grant.token, access: grant.access, contentType: file.type || "application/octet-stream", abortSignal: opts.signal };
  };
  try {
    if (!state) {
      const options = await fresh();
      const created = await withStallGuard(opts.signal, (signal) => sdk.createMultipartUpload(grant.objectKey, { ...options, abortSignal: signal }));
      state = { version: 1, intentId: grant.intentId, objectKey: grant.objectKey, uploadId: created.uploadId,
        key: created.key, parts: [], finalizing: false, expiresAt: grant.intentExpiresAt };
      save(storage, storageKey, state);
    }
    const partCount = Math.ceil(file.size / PART_SIZE);
    // Never trust metadata left in browser storage, even if a different script
    // or an older version wrote it.
    state.parts = state.parts.filter((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= partCount &&
      typeof p.etag === "string" && typeof p.digest === "string");
    const completed = new Map(state.parts.map((part) => [part.partNumber, part]));
    let loaded = 0;
    for (let partNumber = 1; partNumber <= partCount; partNumber++) {
      if (opts.signal?.aborted) throw cancelError();
      const chunk = file.slice((partNumber - 1) * PART_SIZE, Math.min(partNumber * PART_SIZE, file.size));
      const checksum = await digest(chunk);
      const previous = completed.get(partNumber);
      if (!previous || previous.digest !== checksum) {
        const options = await fresh();
        const current = state;
        const part = await withStallGuard(opts.signal, (signal, progress) => sdk.uploadPart(grant.objectKey, chunk, { ...options, abortSignal: signal, uploadId: current.uploadId, key: current.key, partNumber,
          onUploadProgress: (event) => { progress(); opts.onProgress?.(Math.min(0.99, (loaded + event.loaded) / file.size)); } }));
        completed.set(partNumber, { ...part, digest: checksum });
        state.parts = [...completed.values()].sort((a, b) => a.partNumber - b.partNumber);
        save(storage, storageKey, state);
      }
      loaded += chunk.size;
      opts.onProgress?.(Math.min(0.99, loaded / file.size));
    }
    state.finalizing = true; save(storage, storageKey, state);
    const options = await fresh();
    const current = state;
    await withStallGuard(opts.signal, (signal) => sdk.completeMultipartUpload(grant.objectKey, current.parts.map(({ etag, partNumber }) => ({ etag, partNumber })),
      { ...options, abortSignal: signal, uploadId: current.uploadId, key: current.key }));
  } catch (error) {
    if (opts.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      clearResumable(storage, storageKey);
      throw cancelError();
    }
    throw error;
  }
}
