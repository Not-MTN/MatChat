/**
 * Client-side helpers for uploading attachments and profile photos.
 *
 * Two routes, chosen by the server and not by us:
 *
 *  • **Direct** (S3 / Vercel Blob configured): ask `/api/uploads/init` for
 *    permission, PUT the bytes straight to the store using the short-lived
 *    presigned URL it returns, then tell `/api/uploads/complete` to verify them.
 *    The app server never sees the file, which is the only way a 200 MB video
 *    works on a platform that caps a request body at a few megabytes — and the
 *    size/type checks still happen server-side, because `complete` measures the
 *    object instead of believing this code.
 *  • **Proxied** (local disk / Postgres store, or a deployment whose provider
 *    refused to sign): the file is posted to `/api/uploads` as before, with the
 *    `intentId` appended so the server-side row still records the upload.
 *
 * Either way the database only ever receives the small metadata object, and this
 * module never decides a limit: `maxBytes` and `mode` come from the server, so a
 * tampered bundle cannot widen what the backend will accept.
 */

export type UploadKind =
  | "photo" | "video" | "audio" | "document" | "voice" | "video_message" | "avatar"
  /** Hosted media that is never uploaded — the message carries only the URL. */
  | "sticker" | "gif";

export interface UploadMeta {
  key: string;
  url: string;
  type: UploadKind;
  filename: string;
  size: number;
  mimeType: string;
  /** Which store the bytes landed in (s3 | blob | local | db). */
  backend?: string;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  /**
   * Present only for a secret chat, where the bytes uploaded are ciphertext: the
   * nonce they were sealed with and their length. It rides the attachment all the
   * way to the recipient's device, which needs it to open the file — and it is
   * what lets the server refuse an attachment that was never encrypted.
   */
  enc?: { v: number; iv: string; len: number } | null;
}

export interface UploadOptions {
  kind?: UploadKind;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  /** Called with the bytes sent so far (0..1) while the request is in flight. */
  onProgress?: (fraction: number) => void;
  /**
   * The chat the file is destined for. Optional, and only advisory in the
   * security sense: the server checks membership and refuses an upload aimed at a
   * chat the caller is not in. Omitting it (avatars) is fine — the gate then
   * applies at POST /api/messages, as it always did.
   */
  chatId?: string | null;
}

/** What /api/uploads/init answers. */
type InitResponse = {
  intentId: string;
  objectKey: string;
  mode: "presigned" | "proxy";
  maxBytes: number;
  maxBytesLabel?: string;
  url?: string;
  method?: "PUT";
  headers?: Record<string, string>;
};

/** A JSON round trip that never returns is not a slow server — give up. */
const FETCH_TIMEOUT_MS = 60_000;
/** A transfer that stops moving (no bytes, no response) is dead, however big. */
const STALL_TIMEOUT_MS = 60_000;
let stallTimeoutMs = STALL_TIMEOUT_MS;
/** Test seam: shorten the stall window so the guard can be checked without a real dead connection. */
export function __setStallTimeout(ms: number) {
  stallTimeoutMs = ms;
}
export function __resetStallTimeout() {
  stallTimeoutMs = STALL_TIMEOUT_MS;
}

/**
 * XHR has no stall detection: a request whose connection is accepted but never
 * completes fires neither `onload` nor `onerror`, so the promise built on it
 * (and the "Uploading…" spinner the UI built on that promise) would live
 * forever. Re-arm this timer on every upload-progress event and abort when the
 * transfer stops moving — a slow line still emits progress, a dead one never
 * does. Returns a disarmer for the handlers that settle the promise normally.
 */
function armStallGuard(xhr: XMLHttpRequest, onStall: () => void, quietMs = stallTimeoutMs): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      xhr.abort();
      onStall();
    }, quietMs);
  };
  arm();
  xhr.upload.addEventListener("progress", arm);
  return () => {
    if (timer) clearTimeout(timer);
  };
}

async function fetchBounded(input: string, init: RequestInit, ms = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error("The server stopped responding. Check your connection and try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Upload a single file and resolve to its stored metadata.
 *
 * Uses XMLHttpRequest rather than fetch purely so upload progress can be
 * reported — a photo on a phone connection takes long enough that a spinner
 * with no feedback reads as "broken".
 *
 * A failed `init` (offline, or a deployment without the new route) falls through
 * to the proxied upload instead of failing the user's file: the direct path is an
 * optimisation, and the proxied one is still checked on the server.
 */
export async function uploadFile(file: File, opts: UploadOptions = {}): Promise<UploadMeta> {
  const init = await startUpload(file, opts).catch(() => null);
  if (init && init.mode === "presigned" && init.url) {
    await putToPresignedUrl(init.url, init.headers, file, opts.onProgress);
    return completeUpload(init, file, opts);
  }
  return uploadViaProxy(file, { ...opts, intentId: init?.intentId ?? null });
}

async function startUpload(file: File, opts: UploadOptions): Promise<InitResponse> {
  const res = await fetchBounded("/api/uploads/init", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: opts.kind ?? "document",
      size: file.size,
      type: file.type || null,
      filename: file.name.slice(0, 255),
      chatId: opts.chatId ?? null,
    }),
  });
  const json = (await res.json().catch(() => null)) as (InitResponse & { error?: string }) | null;
  if (!res.ok || !json || !("intentId" in json)) {
    throw new Error(json?.error || `Upload could not be started (${res.status})`);
  }
  return json as InitResponse;
}

/**
 * PUT the bytes at the address the server signed.
 *
 * The headers are the ones the server handed back, verbatim, and nothing else:
 * an extra `x-` header would invalidate an S3 signature, and adding the session
 * cookie to a cross-origin request would leak it to the storage provider (which
 * needs no cookie — the URL itself is the authorization).
 */
function putToPresignedUrl(
  url: string,
  headers: Record<string, string> | undefined,
  file: File,
  onProgress?: (fraction: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.responseType = "text";
    for (const [name, value] of Object.entries(headers ?? {})) xhr.setRequestHeader(name, value);
    // A PUT that never completes (bucket unreachable from the user's network,
    // a silently dropped CORS preflight) must end in an error, not an
    // infinite spinner: nothing below fires for a stalled request.
    const disarm = armStallGuard(xhr, () => {
      if (settled) return;
      settled = true;
      disarm();
      reject(
        new Error(
          "The upload stalled (no progress for a minute). Check your connection — if this keeps happening, the storage bucket may be unreachable from your browser or missing a CORS rule allowing PUT."
        )
      );
    });
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      disarm();
      reject(
        new Error(
          "The storage service refused the upload. Check your connection — if this persists, the bucket may be missing a CORS rule allowing PUT."
        )
      );
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      disarm();
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      reject(new Error(`Storage refused the upload (${xhr.status})`));
    };
    xhr.send(file);
  });
}

/** Ask the server to verify what landed, and build the attachment metadata. */
async function completeUpload(init: InitResponse, file: File, opts: UploadOptions): Promise<UploadMeta> {
  const res = await fetchBounded("/api/uploads/complete", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ intentId: init.intentId }),
  });
  const json = (await res.json().catch(() => null)) as
    | (Partial<UploadMeta> & { error?: string; code?: string })
    | null;
  if (!res.ok || !json || !json.key || !json.url) {
    throw new Error(json?.error || `Upload could not be verified (${res.status})`);
  }
  // Intrinsic metadata (dimensions, duration) can only come from the file the
  // browser actually has; the verified fields — key, url, size, mimeType — are the
  // server's answer and are never overwritten by these. The duration is rounded
  // here too, so the presigned path upholds the same integer-milliseconds shape
  // the proxied path has always enforced server-side.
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
  };
}

/** The original path: the bytes go through the app server, which caps them. */
function uploadViaProxy(file: File, opts: UploadOptions & { intentId?: string | null }): Promise<UploadMeta> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("file", file);
    if (opts.kind) body.append("kind", opts.kind);
    if (opts.intentId) body.append("intentId", opts.intentId);
    if (opts.width != null) body.append("width", String(opts.width));
    if (opts.height != null) body.append("height", String(opts.height));
    if (opts.duration != null) body.append("duration", String(Math.round(opts.duration)));

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.responseType = "json";

    let settled = false;
    // A stalled transfer (a serverless host that freezes mid-request, a
    // network that blackholes the body) fires no completion event; the
    // inactivity guard is what turns that into an error.
    const disarm = armStallGuard(xhr, () => {
      if (settled) return;
      settled = true;
      disarm();
      reject(new Error("Upload timed out — the transfer stopped making progress. Check your connection and try again."));
    });
    xhr.upload.onprogress = (event) => {
      if (opts.onProgress && event.lengthComputable && event.total > 0) {
        onProgressFraction(opts.onProgress, event);
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      disarm();
      reject(new Error("Network error — check your connection"));
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      disarm();
      const json = (xhr.response ?? null) as (UploadMeta & { error?: string; detail?: string }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && json) {
        resolve(json);
        return;
      }
      // Keep the server's `detail` (the underlying storage/database reason).
      // Without it the toast shows only the generic "every storage backend is
      // unavailable" line, which is exactly what made the original failure so
      // hard to pin down.
      const base = json?.error || `Upload failed (${xhr.status})`;
      reject(new Error(json?.detail ? `${base} (${json.detail})` : base));
    };
    xhr.send(body);
  });
}

function onProgressFraction(cb: (fraction: number) => void, event: { loaded: number; total: number }) {
  cb(Math.min(1, event.loaded / event.total));
}

/** Per-kind byte ceilings for the server's active storage backend. */
export type UploadLimits = Record<string, number>;

let limitsCache: Promise<UploadLimits> | null = null;

/**
 * The limits the server will enforce right now. They depend on which storage
 * backend is active (the zero-config Postgres fallback caps files lower than a
 * real object store), so asking beats guessing. Cached for the session.
 */
export function fetchUploadLimits(): Promise<UploadLimits> {
  if (!limitsCache) {
    limitsCache = fetch("/api/uploads")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => (json?.limits as UploadLimits) ?? {})
      .catch(() => {
        limitsCache = null;
        return {};
      });
  }
  return limitsCache;
}

/** Read the intrinsic dimensions/duration of an image, video or audio file via a temporary object URL. */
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
      // Same container-fraction caveat as video: the browser reports the
      // duration in seconds as a double, so round to whole milliseconds. A
      // format this browser cannot decode fires onerror and resolves nulls
      // rather than failing the caller.
      const a = document.createElement("audio");
      a.preload = "metadata";
      a.onloadedmetadata = () => {
        clearTimeout(timer);
        done(null, null, Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : null);
      };
      a.onerror = () => {
        clearTimeout(timer);
        done(null, null, null);
      };
      a.src = url;
    } else if (isVideo) {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.muted = true;
      v.onloadedmetadata = () => {
        clearTimeout(timer);
        // Whole milliseconds, always. The browser reports the container's
        // duration as a double in seconds — a 29.97 fps clip is 3.00300…s — so
        // `* 1000` lands on a fraction for almost every real video. Shipped
        // unrounded, that fraction failed the server's integer `attachments`
        // validation and EVERY video send died with 400 "Invalid request
        // body" (photos still worked, which is what made it look like the
        // file, not the metadata). The DB column is an integer anyway.
        done(
          v.videoWidth || null,
          v.videoHeight || null,
          Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : null
        );
      };
      v.onerror = () => {
        clearTimeout(timer);
        done(null, null, null);
      };
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => {
        clearTimeout(timer);
        done(img.naturalWidth || null, img.naturalHeight || null, null);
      };
      img.onerror = () => {
        clearTimeout(timer);
        done(null, null, null);
      };
      img.src = url;
    }
  });
}

/**
 * Shrink a picked image in the browser before uploading it.
 *
 * Phone photos are routinely 5–12 MB; an avatar or a chat photo does not need
 * any of that. Downscaling to `maxEdge` and re-encoding keeps uploads fast on
 * mobile networks and comfortably inside any storage backend's limit. Files
 * that are already small are returned untouched (no needless re-encode).
 */
export async function compressImage(
  file: File,
  { maxEdge = 1600, quality = 0.85 }: { maxEdge?: number; quality?: number } = {}
): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml" || file.type === "image/gif") {
    return file;
  }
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

    // WebP where supported (smaller), JPEG otherwise. A transparent image must
    // not be flattened onto black, so keep PNG for those.
    const type = canvas.toDataURL("image/webp").startsWith("data:image/webp") ? "image/webp" : "image/jpeg";
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    if (!blob || blob.size >= file.size) return file;

    const ext = type === "image/webp" ? "webp" : "jpg";
    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${base}.${ext}`, { type, lastModified: Date.now() });
  } catch {
    return file;
  }
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image"));
    };
    img.src = url;
  });
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Human ceiling for a kind, e.g. "4 MB" — used in "too large" messages. */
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
