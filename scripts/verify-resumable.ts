import assert from "node:assert/strict";
import { clearResumable, readResumable, resumableFileMatches, resumableStorageKey, transferResumable, type MultipartGrant } from "../components/chat/resumable-upload";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(key: string) { return this.map.get(key) ?? null; }
  key(index: number) { return [...this.map.keys()][index] ?? null; }
  removeItem(key: string) { this.map.delete(key); }
  setItem(key: string, value: string) { this.map.set(key, value); }
}
async function main() {
  const storage = new MemoryStorage();
  const bytes = new Uint8Array(17 * 1024 * 1024); bytes.fill(42);
  const file = new File([bytes], "sample.bin", { type: "application/octet-stream", lastModified: 1 });
  const opts = { kind: "document" as const, chatId: "chat" };
  const key = await resumableStorageKey(file, opts);
  const grant: MultipartGrant = { intentId: "intent", objectKey: "attachments/document/user/key", token: "secret-bearer", access: "private", validUntil: Date.now() + 100_000, intentExpiresAt: Date.now() + 3_600_000 };
  const uploaded: number[] = [];
  let fail = true;
  const sdk = {
    createMultipartUpload: async () => ({ key: "key", uploadId: "upload" }),
    uploadPart: async (_path: string, _part: Blob, info: { partNumber: number }) => {
      uploaded.push(info.partNumber);
      if (info.partNumber === 2 && fail) { fail = false; throw new Error("network interrupted"); }
      return { partNumber: info.partNumber, etag: `etag-${info.partNumber}` };
    },
    completeMultipartUpload: async (_path: string, parts: unknown[]) => { assert.equal(parts.length, 3); return {} as never; },
  } as unknown as Parameters<typeof transferResumable>[0]["sdk"];
  const args = { file, grant, storageKey: key, opts, refresh: async () => grant, sdk, storage };
  await assert.rejects(transferResumable(args), /interrupted/);
  assert.deepEqual(uploaded, [1, 2]);
  assert.equal(readResumable(storage, key)?.parts.length, 1);
  assert.ok(!storage.getItem(key)?.includes(grant.token), "must not persist credentials");
  await transferResumable(args);
  assert.deepEqual(uploaded, [1, 2, 2, 3], "first successful part was reused");
  assert.equal(await resumableFileMatches(file, readResumable(storage, key)!), true);
  bytes[9 * 1024 * 1024] = 1;
  const changed = new File([bytes], "sample.bin", { type: file.type, lastModified: 1 });
  assert.equal(await resumableStorageKey(changed, opts), key, "test changes the middle without altering the fingerprint");
  assert.equal(await resumableFileMatches(changed, readResumable(storage, key)!), false, "changed bytes cannot reuse a finished upload");
  await transferResumable({ ...args, file: changed });
  assert.deepEqual(uploaded.slice(-1), [2], "only the changed chunk is reuploaded");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(transferResumable({ ...args, opts: { ...opts, signal: controller.signal } }), { name: "AbortError" });
  assert.equal(readResumable(storage, key), null, "cancellation forgets resume state");
  clearResumable(storage, key);
  storage.setItem(key, JSON.stringify({ version: 1, intentId: "i", objectKey: "x", uploadId: "u", key: "k", expiresAt: Date.now() + 10000, finalizing: false, parts: [null] }));
  assert.equal(readResumable(storage, key), null, "corrupt cached parts cannot crash a later attempt");
  console.log("Resumable multipart interruption, chunk integrity, cancellation and credential-storage checks passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
