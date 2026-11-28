import { withUploadLock } from "./upload-lock";
import { clearResumable, pruneExpiredResumables, readResumable, RESUMABLE_THRESHOLD, resumableFileMatches, resumableStorageKey, transferResumable, type MultipartGrant } from "./resumable-upload";
/**
 * Client-side helpers for uploading attachments and profile photos.
 *
 * v2 even faster:
 * - Small files (<10 MB) use fetch PUT with priority:high (HTTP/2 faster than XHR)
 * - Large files keep XHR for progress
 * - Parallel stat+sniff on server, cached ceiling, concurrency 6 in bulk
 */

export type UploadKind =
  | "photo" | "video" | "audio" | "document" | "voice" | "video_message" | "avatar"
  | "sticker" | "gif";

export interface UploadMeta {
  key: string;
  url: string;
  type: UploadKind;
  filename: string;
  size: number;
  mimeType: string;
  backend?: string;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  /** Generated image variants (from the upload's thumbnail pass). */
  thumbUrl?: string | null;
  dominantColor?: string | null;
  enc?: { v: number; iv: string; len: number } | null;
}

export interface UploadOptions {
  kind?: UploadKind;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  onProgress?: (fraction: number) => void;
  chatId?: string | null;
  /**
   * Address this upload to the song-catalog store (new catalog audio and
   * cover art). The server re-checks the caller's capability and the kind
   * before minting a key — asking without the music.catalog right is refused,
   * and with the store unconfigured the bytes land in the primary chain.
   * Chat media never sets this.
   */
  store?: "songs";
  /**
   * Cancel (4.21). The caller passes an `AbortSignal`; aborting it stops the
   * transfer rather than merely hiding the progress bar — the point of a
   * cancel is that the bytes stop moving. Rejection is an `AbortError`, which
   * the caller is expected to swallow: a cancelled upload is not a failure to
   * report, it is a decision that was carried out.
   */
  signal?: AbortSignal;
  /** Secret attachments are freshly encrypted on each attempt and cannot be reselected for resume. */
  resumable?: boolean;
}

type InitResponse = {
  intentId: string;
  objectKey: string;
  mode: "presigned" | "proxy";
  maxBytes: number;
  maxBytesLabel?: string;
  url?: string;
  method?: "PUT";
  headers?: Record<string, string>;
  backend?: string;
};

const FETCH_TIMEOUT_MS = 60_000;
const STALL_TIMEOUT_MS = 60_000;
let stallTimeoutMs = STALL_TIMEOUT_MS;
export function __setStallTimeout(ms: number) { stallTimeoutMs = ms; }
export function __resetStallTimeout() { stallTimeoutMs = STALL_TIMEOUT_MS; }

function armStallGuard(xhr: XMLHttpRequest, onStall: () => void, quietMs = stallTimeoutMs): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; xhr.abort(); onStall(); }, quietMs);
  };
  arm();
  xhr.upload.addEventListener("progress", arm);
  return () => { if (timer) clearTimeout(timer); };
}

/** A cancelled upload, as a distinctive error rather than a generic failure. */
function abortError(): Error {
  const err = new Error("Upload cancelled");
  err.name = "AbortError";
  return err;
}

export function isUploadCancel(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * One signal that fires when either input does. `AbortSignal.any` is not in
 * every browser this ships to, and a polyfill for it would be more code than
 * this.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort();
      break;
    }
    s.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

async function fetchBounded(input: string, init: RequestInit, ms = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: init.signal ? anySignal([controller.signal, init.signal]) : controller.signal });
  } catch (err) {
    if (init.signal?.aborted) throw abortError();
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error("The server stopped responding. Check your connection and try again.");
    }
    throw err;
  } finally { clearTimeout(timer); }
}

export async function uploadFile(file: File, opts: UploadOptions = {}): Promise<UploadMeta> {
  if (opts.signal?.aborted) throw abortError();
  const canResume = opts.resumable !== false && file.size >= RESUMABLE_THRESHOLD && typeof window !== "undefined" && !!globalThis.crypto?.subtle;
  let storage: Storage | null = null;
  try { if (canResume) storage = window.localStorage; } catch { /* use in-memory multipart only */ }
  if (canResume) pruneExpiredResumables(storage);
  const storageKey = canResume ? await resumableStorageKey(file, opts) : null;
  if (storageKey) return withUploadLock(storageKey, opts.signal, () => uploadFileUnlocked(file, opts, canResume, storageKey, storage));
  return uploadFileUnlocked(file, opts, canResume, storageKey, storage);
}

async function uploadFileUnlocked(file: File, opts: UploadOptions, canResume: boolean, storageKey: string | null, storage: Storage | null): Promise<UploadMeta> {
  // Read after acquiring the cross-tab lock: a previous attempt may have saved
  // a part or completed while this attempt was starting.
  const previous = storageKey ? readResumable(storage, storageKey) : null;
  if (previous && storageKey) {
    // Verify the full file before accepting a completed object after a lost
    // response; the small fingerprint alone cannot distinguish changed middles.
    const sameFinalizedFile = !previous.finalizing || await resumableFileMatches(file, previous);
    if (previous.finalizing && sameFinalizedFile) {
      const confirmed = await completeUpload({ intentId: previous.intentId, objectKey: previous.objectKey, mode: "presigned", maxBytes: file.size }, file, opts).catch(() => null);
      if (confirmed) { clearResumable(storage, storageKey); return confirmed; }
    }
    if (sameFinalizedFile) {
      const grant = await multipartGrant(previous.intentId, file, opts);
      if (grant) {
        const sdk = await multipartSdk(grant);
        await attemptMultipart({ file, grant, storageKey, opts, sdk, storage, refresh: () => refreshMultipartGrant(grant, file, opts) });
        const result = await completeUpload({ intentId: grant.intentId, objectKey: grant.objectKey, mode: "presigned", maxBytes: file.size }, file, opts);
        clearResumable(storage, storageKey); return result;
      }
    }
    clearResumable(storage, storageKey);
  }
  const init = await startUpload(file, opts).catch(() => { if (opts.signal?.aborted) throw abortError(); return null; });
  if (init && init.mode === "presigned" && init.url) {
    if (canResume && storageKey && init.backend === "blob") {
      const grant = await multipartGrant(init.intentId, file, opts);
      if (grant) {
        const sdk = await multipartSdk(grant);
        await attemptMultipart({ file, grant, storageKey, opts, sdk, storage, refresh: () => refreshMultipartGrant(grant, file, opts) });
        const result = await completeUpload(init, file, opts);
        clearResumable(storage, storageKey); return result;
      }
    }
    try {
      await putToPresignedUrl(init.url, init.headers, file, opts.onProgress, opts.signal);
    } catch (err) {
      if (!storeRefusedUs(err)) throw err;
      // The store itself said no (typically: it is full). Ask for a fresh
      // address once — the server retires this intent, skips that store and
      // signs a URL for the next store in the same pool. If it can only offer
      // the same store again there is nothing to gain from a second transfer:
      // the refusal stands and is reported as it happened.
      const again = await startUpload(file, { ...opts, retryOf: init.intentId }).catch(() => null);
      if (!again || again.mode !== "presigned" || !again.url || storeOf(again.objectKey) === storeOf(init.objectKey)) {
        throw err;
      }
      await putToPresignedUrl(again.url, again.headers, file, opts.onProgress, opts.signal);
      return completeUpload(again, file, opts);
    }
    return completeUpload(init, file, opts);
  }
  return uploadViaProxy(file, { ...opts, intentId: init?.intentId ?? null });
}

async function multipartSdk(grant: MultipartGrant) {
  if (grant.protocol === "presigned") {
    const { presignedBlobMultipart } = await import("./blob-presigned-multipart");
    if (!grant.storeId) throw new Error("Missing Blob store identity");
    return presignedBlobMultipart(grant.storeId);
  }
  return import("@vercel/blob/client");
}

async function refreshMultipartGrant(initial: MultipartGrant, file: File, opts: UploadOptions): Promise<MultipartGrant> {
  const next = await requiredMultipartGrant(initial.intentId, file, opts);
  if (next.intentId !== initial.intentId || next.objectKey !== initial.objectKey || next.protocol !== initial.protocol ||
      next.access !== initial.access || next.storeId !== initial.storeId) throw new Error("Upload destination changed. Start again.");
  return next;
}

async function attemptMultipart(params: Parameters<typeof transferResumable>[0]): Promise<void> {
  try { await transferResumable(params); }
  catch (error) {
    if (isUploadCancel(error)) throw error;
    throw new Error(params.storage
      ? "Upload interrupted. Select the same file again in this conversation to resume before the upload expires."
      : "Upload interrupted. Browser storage is unavailable, so select the file again to restart.");
  }
}

/** Only a 409/expired/missing intent falls back to a fresh non-multipart path. */
async function multipartGrant(intentId: string, file: File, opts: UploadOptions): Promise<MultipartGrant | null> {
  if (opts.signal?.aborted) throw abortError();
  const response = await fetchBounded("/api/uploads/multipart", { method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, signal: opts.signal,
    body: JSON.stringify({ intentId, chatId: opts.chatId ?? null, kind: opts.kind ?? "document", size: file.size, type: file.type || null }) });
  if (response.status === 404 || response.status === 409 || response.status === 410) return null;
  if (!response.ok) throw new Error("Could not resume the upload. Check your connection and try again.");
  return response.json() as Promise<MultipartGrant>;
}
async function requiredMultipartGrant(intentId: string, file: File, opts: UploadOptions): Promise<MultipartGrant> {
  const grant = await multipartGrant(intentId, file, opts);
  if (!grant) throw new Error("This upload expired. Select the file again to start over.");
  return grant;
}

/** The store a key is addressed to: its first path segment ("photos", "photos2", "attachments"). */
function storeOf(objectKey: string | undefined): string {
  return (objectKey ?? "").split("/")[0] ?? "";
}

/** A definite answer from the storage service, as opposed to a stall or a lost connection. */
function storeRefusedUs(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /storage refused|storage service refused/i.test(message);
}

async function startUpload(file: File, opts: UploadOptions & { retryOf?: string }): Promise<InitResponse> {
  const res = await fetchBounded("/api/uploads/init", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      kind: opts.kind ?? "document",
      size: file.size,
      type: file.type || null,
      filename: file.name.slice(0, 255),
      chatId: opts.chatId ?? null,
      ...(opts.store ? { store: opts.store } : {}),
      ...(opts.retryOf ? { retryOf: opts.retryOf } : {}),
    }),
  });
  const json = (await res.json().catch(() => null)) as (InitResponse & { error?: string }) | null;
  if (!res.ok || !json || !("intentId" in json)) {
    throw new Error(json?.error || `Upload could not be started (${res.status})`);
  }
  return json as InitResponse;
}

/**
 * Even faster: small files use fetch PUT with high priority, large files use
 * XHR for progress. The fetch path carries its own stall guard (same
 * configurable window as XHR): a PUT whose connection is accepted but never
 * answers — a dropped CORS preflight, a blackholed route, a frozen function —
 * is aborted and reported, not left spinning forever.
 */
async function putToPresignedUrl(
  url: string,
  headers: Record<string, string> | undefined,
  file: File,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw abortError();
  const FAST_THRESHOLD = 10 * 1024 * 1024;

  if (file.size < FAST_THRESHOLD && typeof fetch !== "undefined") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), stallTimeoutMs);
    try {
      onProgress?.(0.05);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "PUT",
          body: file,
          headers: headers as HeadersInit,
          priority: "high",
          // keepalive only where the browser permits it (64 KiB quota). An
          // upload is not an unload-time signal — it must die with the page,
          // and a body over the quota would throw and silently force the XHR
          // fallback for every file in the 64 KB–10 MB band.
          keepalive: file.size <= 64 * 1024,
          signal: signal ? anySignal([controller.signal, signal]) : controller.signal,
        } as RequestInit & { priority?: string; keepalive?: boolean });
      } catch (err) {
        // If our stall timer fired, the abort is the story — not a retryable
        // network error, so do not fall through to a second (XHR) attempt.
        if (controller.signal.aborted) {
          throw new Error("The upload stalled (no response from storage). Check your connection.");
        }
        throw err;
      }
      onProgress?.(1);
      if (res.ok) return;
      if (res.status >= 400 && res.status < 500) {
        throw new Error(`Storage refused the upload (${res.status})`);
      }
      // 5xx -> fallback to XHR retry
    } catch (err) {
      if (signal?.aborted) throw abortError();
      const message = (err as Error).message;
      if (message.includes("Storage refused")) throw err;
      if (message.includes("stalled")) throw err;
      // A genuine network error (fetch threw before our timer): fall through to
      // the XHR retry below, which has its own stall guard.
    } finally {
      clearTimeout(timer);
    }
  }

  if (signal?.aborted) throw abortError();
  return new Promise((resolve, reject) => {
    let settled = false;
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.responseType = "text";
    for (const [name, value] of Object.entries(headers ?? {})) xhr.setRequestHeader(name, value);
    const disarm = armStallGuard(xhr, () => {
      if (settled) return;
      settled = true;
      disarm();
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("The upload stalled (no progress for a minute). Check your connection."));
    });
    // A cancel mid-transfer aborts the request; the stall guard is disarmed so
    // the rejection says "cancelled" rather than "stalled", which are different
    // stories to the person who pressed the button.
    const onAbort = () => {
      if (settled) return;
      settled = true;
      disarm();
      try {
        xhr.abort();
      } catch {}
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      disarm();
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("The storage service refused the upload. Check CORS for PUT."));
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      disarm();
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      reject(new Error(`Storage refused the upload (${xhr.status})`));
    };
    try { xhr.send(file); } catch (error) { settled = true; disarm(); signal?.removeEventListener("abort", onAbort); reject(error); }
  });
}

async function completeUpload(init: InitResponse, file: File, opts: UploadOptions): Promise<UploadMeta> {
  if (opts.signal?.aborted) throw abortError();
  const res = await fetchBounded("/api/uploads/complete", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ intentId: init.intentId }),
    signal: opts.signal,
  });
  if (opts.signal?.aborted) throw abortError();
  const json = (await res.json().catch(() => null)) as (Partial<UploadMeta> & { error?: string; code?: string }) | null;
  if (opts.signal?.aborted) throw abortError();
  if (!res.ok || !json || !json.key || !json.url) {
    throw new Error(json?.error || `Upload could not be verified (${res.status})`);
  }
  return {
    key: json.key,
    url: json.url,
    type: (json.type as UploadKind) ?? opts.kind ?? "document",
    filename: file.name,
    size: json.size ?? file.size,
    mimeType: json.mimeType ?? file.type,
    backend: json.backend,
    width: opts.width ?? null,
    height: opts.height ?? null,
    duration: opts.duration != null ? Math.round(opts.duration) : null,
    thumbUrl: json.thumbUrl ?? null,
    dominantColor: json.dominantColor ?? null,
  };
}

function uploadViaProxy(file: File, opts: UploadOptions & { intentId?: string | null }): Promise<UploadMeta> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { reject(abortError()); return; }
    const body = new FormData();
    body.append("file", file);
    if (opts.kind) body.append("kind", opts.kind);
    if (opts.store) body.append("store", opts.store);
    if (opts.intentId) body.append("intentId", opts.intentId);
    if (opts.width != null) body.append("width", String(opts.width));
    if (opts.height != null) body.append("height", String(opts.height));
    if (opts.duration != null) body.append("duration", String(Math.round(opts.duration)));

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.responseType = "json";
    let settled = false;
    const cleanup = () => { disarm(); opts.signal?.removeEventListener("abort", onAbort); };
    const disarm = armStallGuard(xhr, () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Upload timed out — transfer stalled."));
    });
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try { xhr.abort(); } catch { /* already closed */ }
      reject(abortError());
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) { onAbort(); return; }
    xhr.upload.onprogress = (event) => {
      if (opts.onProgress && event.lengthComputable && event.total > 0) {
        onProgressFraction(opts.onProgress, event);
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Network error — check your connection"));
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const json = (xhr.response ?? null) as (UploadMeta & { error?: string; detail?: string }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && json) { resolve(json); return; }
      const base = json?.error || `Upload failed (${xhr.status})`;
      reject(new Error(json?.detail ? `${base} (${json.detail})` : base));
    };
    try { xhr.send(body); } catch (error) { settled = true; cleanup(); reject(error); }
  });
}

function onProgressFraction(cb: (fraction: number) => void, event: { loaded: number; total: number }) {
  cb(Math.min(1, event.loaded / event.total));
}

export type UploadLimits = Record<string, number>;
let limitsCache: Promise<UploadLimits> | null = null;
export function fetchUploadLimits(): Promise<UploadLimits> {
  if (!limitsCache) {
    limitsCache = fetch("/api/uploads")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => (json?.limits as UploadLimits) ?? {})
      .catch(() => { limitsCache = null; return {}; });
  }
  return limitsCache;
}

export function probeFile(file: File): Promise<{ width: number | null; height: number | null; duration: number | null }> {
  return new Promise((resolve) => {
    const isVideo = file.type.startsWith("video/");
    const isAudio = file.type.startsWith("audio/");
    if (!file.type.startsWith("image/") && !isVideo && !isAudio) {
      resolve({ width: null, height: null, duration: null });
      return;
    }
    const url = URL.createObjectURL(file);
    const done = (w: number | null, h: number | null, d: number | null) => {
      URL.revokeObjectURL(url);
      resolve({ width: w, height: h, duration: d });
    };
    const timer = setTimeout(() => done(null, null, null), 5000);
    if (isAudio) {
      const a = document.createElement("audio");
      a.preload = "metadata";
      a.onloadedmetadata = () => { clearTimeout(timer); done(null, null, Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : null); };
      a.onerror = () => { clearTimeout(timer); done(null, null, null); };
      a.src = url;
    } else if (isVideo) {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.muted = true;
      v.onloadedmetadata = () => {
        clearTimeout(timer);
        done(v.videoWidth || null, v.videoHeight || null, Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : null);
      };
      v.onerror = () => { clearTimeout(timer); done(null, null, null); };
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => { clearTimeout(timer); done(img.naturalWidth || null, img.naturalHeight || null, null); };
      img.onerror = () => { clearTimeout(timer); done(null, null, null); };
      img.src = url;
    }
  });
}

export async function compressImage(
  file: File,
  { maxEdge = 1600, quality = 0.85 }: { maxEdge?: number; quality?: number } = {}
): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml" || file.type === "image/gif") return file;
  try {
    const bitmap = await loadImage(file);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const type = canvas.toDataURL("image/webp").startsWith("data:image/webp") ? "image/webp" : "image/jpeg";
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    if (!blob || blob.size >= file.size) return file;
    const ext = type === "image/webp" ? "webp" : "jpg";
    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${base}.${ext}`, { type, lastModified: Date.now() });
  } catch { return file; }
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read that image")); };
    img.src = url;
  });
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
export function formatLimit(bytes: number | undefined): string {
  if (!bytes) return "";
  const mb = bytes / 1024 / 1024;
  return mb >= 1 ? `${Math.round(mb)} MB` : `${Math.round(bytes / 1024)} KB`;
}
export function formatDuration(ms: number | null): string {
  if (ms == null) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}
