import assert from "node:assert/strict";
import { presignUrl } from "@vercel/blob";
import { presignedBlobMultipart } from "../components/chat/blob-presigned-multipart";
import { readResumable, resumableStorageKey, transferResumable, type MultipartGrant } from "../components/chat/resumable-upload";

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

type Request = { url: string; headers: Record<string, string>; body?: XMLHttpRequestBodyInit };
const requests: Request[] = [];
let failPart = true;
class FakeXhr {
  responseType = ""; response: unknown; status = 0;
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onerror?: () => void; onload?: () => void;
  private url = ""; private headers: Record<string, string> = {};
  open(method: string, url: string) { assert.equal(method, "POST"); this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body?: XMLHttpRequestBodyInit) {
    requests.push({ url: this.url, headers: this.headers, body });
    queueMicrotask(() => {
      const action = this.headers["x-mpu-action"];
      this.status = 200;
      if (action === "create") this.response = { key: "key with ü", uploadId: "upload-id" };
      else if (action === "upload") {
        if (this.headers["x-mpu-part-number"] === "2" && failPart) { failPart = false; this.status = 503; this.response = {}; }
        else this.response = { etag: `etag-${this.headers["x-mpu-part-number"]}` };
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 5 });
      } else if (action === "complete") this.response = { pathname: "files/document/a", url: "https://example.test/a" };
      this.onload?.();
    });
  }
  abort() {}
}

async function main() {
  const previous = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  try {
    const validUntil = Date.now() + 600000;
    const pathname = "files/document/a";
    const scope = { storeId: "teststore", pathname, operations: ["put"], validUntil, maximumSizeInBytes: 18000000, allowedContentTypes: ["application/octet-stream"] };
    const delegationToken = `${Buffer.from(JSON.stringify(scope)).toString("base64url")}.signature`;
    const signed = { delegationToken, clientSigningToken: "test-key", validUntil };
    const { presignedUrl } = await presignUrl(signed, { operation: "put", pathname, access: "private", allowOverwrite: false, addRandomSuffix: false });
    const url = new URL(presignedUrl); url.pathname = "/mpu";
    const grant: MultipartGrant = { intentId: "intent", objectKey: pathname, token: url.toString(), validUntil,
      intentExpiresAt: validUntil, access: "private", protocol: "presigned", storeId: "store_teststore" };
    const file = new File([new Uint8Array(17 * 1024 * 1024)], "file.bin", { type: "application/octet-stream" });
    const opts = { kind: "document" as const, chatId: "chat" };
    const storage = new MemoryStorage(); const storageKey = await resumableStorageKey(file, opts);
    const args = { file, grant, storageKey, opts, storage, sdk: presignedBlobMultipart("store_teststore"), refresh: async () => grant };
    await assert.rejects(transferResumable(args), /503/);
    assert.equal(readResumable(storage, storageKey)?.parts.length, 1);
    await transferResumable(args);
    assert.deepEqual(requests.map((r) => `${r.headers["x-mpu-action"]}:${r.headers["x-mpu-part-number"] || 0}`), ["create:0", "upload:1", "upload:2", "upload:2", "upload:3", "complete:0"]);
    for (const request of requests) {
      const u = new URL(request.url);
      assert.equal(u.pathname, "/mpu"); assert.equal(u.searchParams.get("pathname"), pathname);
      assert.equal(u.searchParams.get("vercel-blob-delegation"), delegationToken);
      assert.ok(u.searchParams.get("vercel-blob-signature"));
      assert.equal(request.headers["x-vercel-blob-store-id"], "teststore");
      assert.equal(request.headers["x-vercel-blob-access"], "private");
      assert.equal(request.headers["x-content-type"], "application/octet-stream");
      assert.equal(request.headers.authorization, undefined);
      if (request.headers["x-mpu-key"]) assert.equal(request.headers["x-mpu-key"], encodeURIComponent("key with ü"));
    }
    assert.deepEqual(JSON.parse(requests.at(-1)!.body as string), [1, 2, 3].map((partNumber) => ({ etag: `etag-${partNumber}`, partNumber })));
    assert.ok(!storage.getItem(storageKey)?.includes(delegationToken));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(args.sdk.createMultipartUpload(pathname, { token: grant.token, access: "private", abortSignal: controller.signal }), { name: "AbortError" });
    console.log("OIDC presigned multipart adapter: scoped URL, headers, interruption, resume, cancellation and credential storage passed (stub only).");
  } finally { globalThis.XMLHttpRequest = previous; }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
