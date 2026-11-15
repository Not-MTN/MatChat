import assert from "node:assert/strict";
import { withUploadLock } from "../components/chat/upload-lock";

async function main() {
  const held = new Set<string>();
  const locks = {
    async request(name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) {
      assert.equal(options.mode, "exclusive");
      assert.equal(options.ifAvailable, true);
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({ name, mode: "exclusive" }); }
      finally { held.delete(name); }
    },
  } as LockManager;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const first = withUploadLock("same", undefined, async () => { await pending; return 1; }, locks);
  await assert.rejects(withUploadLock("same", undefined, async () => 2, locks), /already uploading/);
  assert.equal(await withUploadLock("different", undefined, async () => 3, locks), 3);
  release(); assert.equal(await first, 1);
  assert.equal(await withUploadLock("same", undefined, async () => 4, locks), 4);
  await assert.rejects(withUploadLock("same", undefined, async () => { throw new Error("failure"); }, locks), /failure/);
  assert.equal(await withUploadLock("same", undefined, async () => 5, locks), 5, "failure must release the lock");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(withUploadLock("same", controller.signal, async () => 6, locks), { name: "AbortError" });
  assert.equal(await withUploadLock("same", undefined, async () => 7, locks), 7, "cancel must release the lock");
  assert.equal(await withUploadLock("same", undefined, async () => 8, undefined), 8, "no-Web-Locks fallback runs");
  console.log("Upload cross-tab lock: exclusion, independence, failure, cancellation and fallback passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
