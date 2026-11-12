import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo });

test("a suspension revokes sessions, denies sign-in, and reinstatement does not revive them", async ({ page, browser }) => {
  const peer = await browser.newContext({ storageState: STATE.peer });
  const other = await peer.newPage();
  try {
    await page.goto("/"); await other.goto("/");
    const me = await other.evaluate(async () => (await fetch("/api/me")).json());
    const chats = await page.evaluate(async () => (await fetch("/api/chats")).json());
    const direct = (Array.isArray(chats) ? chats : chats.chats).find((chat: { type: string; peer?: { id: string } }) => chat.type === "direct" && chat.peer?.id === me.id);
    expect(direct).toBeTruthy();
    await other.evaluate(() => {
      const state = { ready: false, closed: false, text: "" };
      (window as unknown as { testStream: typeof state }).testStream = state;
      void (async () => {
        try {
          const response = await fetch("/api/events");
          const reader = response.body!.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const next = await reader.read();
            if (next.done) break;
            const chunk = decoder.decode(next.value);
            state.text += chunk;
            if (state.text.includes("event: ready")) state.ready = true;
          }
        } finally { state.closed = true; }
      })();
    });
    await other.waitForFunction(() => (window as unknown as { testStream: { ready: boolean } }).testStream.ready);
    const filed = await page.evaluate(async (id) => (await fetch("/api/reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetType: "user", targetId: id, reason: "spam" }) })).json(), me.id);
    expect(filed.ok).toBe(true);
    const queue = await page.evaluate(async () => (await fetch("/api/admin/reports?status=open")).json());
    const report = queue.reports.find((item: { targetId: string }) => item.targetId === me.id);
    expect(report).toBeTruthy();
    const action = async (kind: "suspend" | "reinstate") => page.evaluate(async ({ id, kind }) => {
      const r = await fetch(`/api/admin/reports/${id}/account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: kind, reason: "Browser test moderation" }) });
      return { status: r.status, body: await r.json() };
    }, { id: report.id, kind });
    expect((await action("suspend")).status).toBe(200);
    await other.evaluate(() => { (window as unknown as { testStream: { text: string } }).testStream.text = ""; });
    await page.evaluate(async (chatId) => fetch(`/api/chats/${chatId}/typing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active: true }) }), direct.id);
    await other.waitForFunction(() => (window as unknown as { testStream: { closed: boolean } }).testStream.closed, null, { timeout: 15_000 });
    expect(await other.evaluate(() => (window as unknown as { testStream: { text: string } }).testStream.text)).not.toContain("event: typing");
    expect(await other.evaluate(async () => (await fetch("/api/me")).status)).toBe(401);
    const attempt = await other.evaluate(async () => {
      const r = await fetch("/api/auth/sign-in/email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "mira@example.com", password: "demo1234" }) });
      return r.status;
    });
    expect(attempt).toBeGreaterThanOrEqual(400);
    expect(await other.evaluate(async () => (await fetch("/api/me")).status)).toBe(401);
    expect((await action("reinstate")).status).toBe(200);
    expect(await other.evaluate(async () => (await fetch("/api/me")).status)).toBe(401);
  } finally { await peer.close(); }
});
