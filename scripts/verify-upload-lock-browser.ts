/** Real Chromium Web Locks test; no storage provider or production data involved. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { chromium } from "playwright";
import ts from "typescript";

async function main() {
  const source = ts.transpileModule(readFileSync("components/chat/upload-lock.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", req.url === "/lock.js" ? "text/javascript" : "text/html");
    res.end(req.url === "/lock.js" ? source : "<!doctype html><title>Upload lock test</title>");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: (process.env.E2E_CHROMIUM_ARGS || "").split(/\s+/).filter(Boolean) });
  try {
    const context = await browser.newContext();
    const first = await context.newPage(), second = await context.newPage();
    await Promise.all([first.goto(`http://127.0.0.1:${address.port}`), second.goto(`http://127.0.0.1:${address.port}`)]);
    await first.evaluate(async () => {
      const url = "/lock.js";
      const mod = await import(/* webpackIgnore: true */ url);
      const state = globalThis as unknown as { acquired: boolean; release: () => void };
      const wait = new Promise<void>((resolve) => { state.release = resolve; });
      void mod.withUploadLock("same", undefined, async () => { state.acquired = true; await wait; });
    });
    await first.waitForFunction(() => (globalThis as unknown as { acquired?: boolean }).acquired);
    const denied = await second.evaluate(async () => {
      const url = "/lock.js";
      const mod = await import(/* webpackIgnore: true */ url);
      try { await mod.withUploadLock("same", undefined, async () => "ran"); return "ran"; }
      catch (error) { return (error as Error).message; }
    });
    assert.match(denied, /already uploading/);
    const different = await second.evaluate(async () => {
      const url = "/lock.js";
      const mod = await import(/* webpackIgnore: true */ url);
      return mod.withUploadLock("different", undefined, async () => "ok");
    });
    assert.equal(different, "ok");
    // Closing a tab must release the browser lock even without application cleanup.
    await first.close();
    await second.waitForFunction(async () => {
      const url = "/lock.js";
      const mod = await import(/* webpackIgnore: true */ url);
      try { return await mod.withUploadLock("same", undefined, async () => true); }
      catch { return false; }
    });
    await context.close();
    console.log("Chromium Web Locks: same-file exclusion, independent files and tab-close release passed.");
  } finally { await browser.close(); server.close(); await once(server, "close"); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
