"use client";
import type { MultipartSdk } from "./resumable-upload";

/**
 * Manual multipart protocol for an OIDC-issued presigned Blob URL. The public
 * SDK's resumable methods require a legacy client token, while its presigned
 * upload method does not expose the upload ID. This uses the same /mpu actions
 * and headers as the SDK; the URL is an ephemeral, key-scoped bearer credential
 * and is never written into the resume record.
 */
export function presignedBlobMultipart(storeId: string): MultipartSdk {
  const normalizedStore = storeId.startsWith("store_") ? storeId.slice(6) : storeId;
  async function request<T>(action: "create" | "upload" | "complete", options: {
    token: string; access: "public" | "private"; contentType?: string; abortSignal?: AbortSignal;
    uploadId?: string; key?: string; partNumber?: number;
    onUploadProgress?: (event: { loaded: number; total: number; percentage: number }) => void;
  }, body?: XMLHttpRequestBodyInit): Promise<T> {
    if (options.abortSignal?.aborted) throw new DOMException("Upload cancelled", "AbortError");
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      const cleanup = () => options.abortSignal?.removeEventListener("abort", abort);
      const abort = () => {
        if (settled) return;
        settled = true; cleanup();
        try { xhr.abort(); } catch { /* already closed */ }
        reject(new DOMException("Upload cancelled", "AbortError"));
      };
      try {
        xhr.open("POST", options.token);
        xhr.responseType = "json";
        xhr.setRequestHeader("x-api-version", "13");
        xhr.setRequestHeader("x-vercel-blob-store-id", normalizedStore);
        xhr.setRequestHeader("x-vercel-blob-access", options.access);
        xhr.setRequestHeader("x-mpu-action", action);
        xhr.setRequestHeader("x-add-random-suffix", "0");
        xhr.setRequestHeader("x-allow-overwrite", "0");
        if (body instanceof Blob) xhr.setRequestHeader("x-content-length", String(body.size));
        if (options.contentType) xhr.setRequestHeader("x-content-type", options.contentType);
        if (options.uploadId) xhr.setRequestHeader("x-mpu-upload-id", options.uploadId);
        if (options.key) xhr.setRequestHeader("x-mpu-key", encodeURIComponent(options.key));
        if (options.partNumber) xhr.setRequestHeader("x-mpu-part-number", String(options.partNumber));
        if (action === "complete") xhr.setRequestHeader("content-type", "application/json");
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) options.onUploadProgress?.({ loaded: event.loaded, total: event.total, percentage: event.total ? event.loaded * 100 / event.total : 0 });
        };
        xhr.onerror = () => { if (!settled) { settled = true; cleanup(); reject(new Error("Blob multipart request failed")); } };
        xhr.onload = () => {
          if (settled) return;
          settled = true; cleanup();
          if (xhr.status < 200 || xhr.status >= 300 || !xhr.response || typeof xhr.response !== "object") {
            reject(new Error(`Blob multipart request failed (${xhr.status})`)); return;
          }
          resolve(xhr.response as T);
        };
        options.abortSignal?.addEventListener("abort", abort, { once: true });
        if (options.abortSignal?.aborted) { abort(); return; }
        xhr.send(body);
      } catch (error) { settled = true; cleanup(); reject(error); }
    });
  }
  return {
    async createMultipartUpload(_pathname, options) {
      const result = await request<{ key?: unknown; uploadId?: unknown }>("create", options);
      if (typeof result.key !== "string" || typeof result.uploadId !== "string") throw new Error("Invalid multipart response");
      return { key: result.key, uploadId: result.uploadId };
    },
    async uploadPart(_pathname, body, options) {
      const result = await request<{ etag?: unknown }>("upload", options, body as XMLHttpRequestBodyInit);
      if (typeof result.etag !== "string" || !result.etag) throw new Error("Invalid multipart response");
      return { etag: result.etag, partNumber: options.partNumber };
    },
    async completeMultipartUpload(_pathname, parts, options) {
      return request<Awaited<ReturnType<MultipartSdk["completeMultipartUpload"]>>>("complete", options, JSON.stringify(parts));
    },
  };
}
