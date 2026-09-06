/**
 * Client-side helpers for uploading attachments and profile photos.
 *
 * The bytes go to /api/uploads → whichever object store the server picked (S3,
 * Vercel Blob, local disk in dev, or the Postgres fallback). The database only
 * ever receives the small metadata object returned here, as part of the message
 * or profile it belongs to.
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
}

export interface UploadOptions {
  kind?: UploadKind;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  /** Called with the bytes sent so far (0..1) while the request is in flight. */
  onProgress?: (fraction: number) => void;
}

/**
 * Upload a single file and resolve to its stored metadata.
 *
 * Uses XMLHttpRequest rather than fetch purely so upload progress can be
 * reported — a photo on a phone connection takes long enough that a spinner
 * with no feedback reads as "broken".
 */
export function uploadFile(file: File, opts: UploadOptions = {}): Promise<UploadMeta> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("file", file);
    if (opts.kind) body.append("kind", opts.kind);
    if (opts.width != null) body.append("width", String(opts.width));
    if (opts.height != null) body.append("height", String(opts.height));
    if (opts.duration != null) body.append("duration", String(Math.round(opts.duration)));

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.responseType = "json";

    xhr.upload.onprogress = (event) => {
      if (opts.onProgress && event.lengthComputable && event.total > 0) {
        opts.onProgress(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onerror = () => reject(new Error("Network error — check your connection"));
    xhr.ontimeout = () => reject(new Error("Upload timed out"));
    xhr.onload = () => {
      const json = (xhr.response ?? null) as
        | (UploadMeta & { error?: string; detail?: string })
        | null;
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

/** Read the intrinsic dimensions of an image/video via a temporary object URL. */
export function probeFile(file: File): Promise<{ width: number | null; height: number | null; duration: number | null }> {
  return new Promise((resolve) => {
    const isVideo = file.type.startsWith("video/");
    if (!file.type.startsWith("image/") && !isVideo) {
      resolve({ width: null, height: null, duration: null });
      return;
    }
    const url = URL.createObjectURL(file);
    const done = (w: number | null, h: number | null, d: number | null) => {
      URL.revokeObjectURL(url);
      resolve({ width: w, height: h, duration: d });
    };
    const timer = setTimeout(() => done(null, null, null), 5000);
    if (isVideo) {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.muted = true;
      v.onloadedmetadata = () => {
        clearTimeout(timer);
        done(v.videoWidth || null, v.videoHeight || null, Number.isFinite(v.duration) ? v.duration * 1000 : null);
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
