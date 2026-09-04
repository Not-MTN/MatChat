/**
 * Client-side helpers for uploading message attachments.
 *
 * The bytes go to /api/uploads → object storage (cloud, or the local backend in
 * dev/demo). The database only ever receives the small metadata object returned
 * here, as part of the message it belongs to.
 */

export type UploadKind =
  | "photo" | "video" | "audio" | "document" | "voice" | "video_message";

export interface UploadMeta {
  key: string;
  url: string;
  type: UploadKind;
  filename: string;
  size: number;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}

/** Upload a single file and resolve to its stored metadata. */
export async function uploadFile(
  file: File,
  opts: { kind?: UploadKind; width?: number | null; height?: number | null; duration?: number | null } = {}
): Promise<UploadMeta> {
  const body = new FormData();
  body.append("file", file);
  if (opts.kind) body.append("kind", opts.kind);
  if (opts.width != null) body.append("width", String(opts.width));
  if (opts.height != null) body.append("height", String(opts.height));
  if (opts.duration != null) body.append("duration", String(Math.round(opts.duration)));

  const res = await fetch("/api/uploads", { method: "POST", body });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error((json as { error?: string })?.error || "Upload failed");
  return json as UploadMeta;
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

export function formatBytes(bytes: number | null): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}
