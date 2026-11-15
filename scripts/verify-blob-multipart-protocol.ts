/** Real Blob SDK against a local protocol stub, not a Vercel integration test. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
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
async function main() {
  const received: { action: string; part: number; bytes: number; access: string | undefined; auth: string | undefined }[] = [];
  let failPart = true;
  const server = createServer(async (req, res) => {
    let bytes = 0; const chunks: Buffer[] = [];
    for await (const chunk of req) { const buf = Buffer.from(chunk); bytes += buf.length; if (req.headers["x-mpu-action"] === "complete") chunks.push(buf); }
    const action = String(req.headers["x-mpu-action"]);
    const part = Number(req.headers["x-mpu-part-number"] ?? 0);
    received.push({ action, part, bytes, access: String(req.headers["x-vercel-blob-access"]), auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    if (action === "create") return res.end(JSON.stringify({ key: "server-key", uploadId: "server-upload" }));
    if (action === "upload" && part === 2 && failPart) {
      failPart = false; res.statusCode = 400;
      return res.end(JSON.stringify({ error: { code: "bad_request", message: "injected interruption" } }));
    }
    if (action === "upload") return res.end(JSON.stringify({ etag: `etag-${part}` }));
    if (action === "complete") {
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), [1, 2, 3].map((partNumber) => ({ etag: `etag-${partNumber}`, partNumber })));
      return res.end(JSON.stringify({ url: "https://store.private.blob.vercel-storage.com/a", pathname: "a", contentType: "application/octet-stream" }));
    }
    res.statusCode = 400; res.end(JSON.stringify({ error: { code: "bad_request" } }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  process.env.VERCEL_BLOB_API_URL = `http://127.0.0.1:${address.port}`;
  try {
    const sdk = await import("@vercel/blob/client");
    const validUntil = Date.now() + 15 * 60_000;
    const signed = await sdk.generateClientTokenFromReadWriteToken({ token: "vercel_blob_rw_store_testsecret", pathname: "files/document/a",
      maximumSizeInBytes: 12345678, allowedContentTypes: ["application/octet-stream"], validUntil, addRandomSuffix: false, allowOverwrite: false });
    const signedPayload = Buffer.from(signed.split("_")[4], "base64").toString().split(".")[1];
    const constraints = JSON.parse(Buffer.from(signedPayload, "base64").toString());
    assert.deepEqual(constraints, { pathname: "files/document/a", maximumSizeInBytes: 12345678,
      allowedContentTypes: ["application/octet-stream"], validUntil, addRandomSuffix: false, allowOverwrite: false });
    const bytes = new Uint8Array(17 * 1024 * 1024).fill(37);
    const file = new File([bytes], "protocol.bin", { type: "application/octet-stream", lastModified: 1 });
    const opts = { kind: "document" as const, chatId: "chat" };
    const storage = new MemoryStorage(); const storageKey = await resumableStorageKey(file, opts);
    const grant: MultipartGrant = { intentId: "intent", objectKey: "files/document/a", token: "vercel_blob_client_store_initial", access: "private", validUntil: Date.now() + 1000, intentExpiresAt: Date.now() + 3600000 };
    let refreshes = 0;
    const refreshed = { ...grant, token: "vercel_blob_client_store_refreshed", validUntil: Date.now() + 900000 };
    const args = { file, grant, storageKey, opts, storage, sdk, refresh: async () => { refreshes++; return refreshed; } };
    await assert.rejects(transferResumable(args), /injected interruption/);
    assert.equal(readResumable(storage, storageKey)?.parts.length, 1);
    await transferResumable(args);
    assert.deepEqual(received.map(({ action, part }) => `${action}:${part}`), ["create:0", "upload:1", "upload:2", "upload:2", "upload:3", "complete:0"]);
    assert.deepEqual(received.filter((row) => row.action === "upload").map((row) => row.bytes), [8, 8, 8, 1].map((n) => n * 1024 * 1024));
    assert.ok(received.every((row) => row.auth === `Bearer ${refreshed.token}`));
    assert.ok(received.every((row) => row.access === "private"));
    assert.equal(refreshes, 2);
    assert.ok(!storage.getItem(storageKey)?.includes("vercel_blob_client_"));
    console.log("Real Blob SDK protocol stub: refresh, access, interruption, resumption, parts and credentials passed (no external provider used).");
  } finally { server.close(); await once(server, "close"); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
