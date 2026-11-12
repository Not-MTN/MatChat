import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo });

test("reporter can file a report but only an administrator can review and resolve it", async ({ page, browser }) => {
  const peer = await browser.newContext({ storageState: STATE.peer });
  const reporter = await peer.newPage();
  try {
    await page.goto("/");
    await reporter.goto("/");
    const admin = await page.evaluate(async () => (await fetch("/api/me")).json());
    const other = await reporter.evaluate(async () => (await fetch("/api/me")).json());
    expect(admin.id).toBeTruthy();
    expect(other.id).toBeTruthy();
    const filed = await reporter.evaluate(async (id) => {
      const response = await fetch("/api/reports", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "user", targetId: id, reason: "spam", details: "Browser integration test" }) });
      return { status: response.status, body: await response.json() };
    }, admin.id);
    expect(filed.status).toBe(200);
    expect(filed.body.ok).toBe(true);
    expect(await reporter.evaluate(async () => (await fetch("/api/admin/reports")).status)).toBe(403);
    const queue = await page.evaluate(async () => (await fetch("/api/admin/reports?status=open&limit=50")).json());
    const report = queue.reports.find((row: { targetId: string; reporter: { id: string } | null }) => row.targetId === admin.id && row.reporter?.id === other.id);
    expect(report).toBeTruthy();
    const detail = await page.evaluate(async (id) => (await fetch(`/api/admin/reports/${id}`)).json(), report.id);
    expect(detail.target.kind).toBe("user");
    expect(detail.target.id).toBe(admin.id);
    expect(detail.target.email).toBeUndefined();
    const result = await page.evaluate(async (id) => {
      const response = await fetch(`/api/admin/reports/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "dismissed" }) });
      return { status: response.status, body: await response.json() };
    }, report.id);
    expect(result.status).toBe(200);
    expect(result.body.resolved).toBe(true);
  } finally { await peer.close(); }
});
