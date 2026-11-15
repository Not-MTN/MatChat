import { expect, test } from "@playwright/test";
import { STATE, listChats } from "./helpers";

test.use({ storageState: STATE.demo, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("phone-sized conversation supports reminders, activity and library navigation", async ({ page }) => {
  await page.goto("/");
  const chat = (await listChats(page)).find((item) => item.type === "direct");
  expect(chat).toBeTruthy();
  await page.goto(`/?chat=${chat!.id}`);
  const thread = page.locator("[data-thread-scroll]");
  const row = thread.locator("[data-message-id]").first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  // Touch and hold the bubble; unlike a forced click this exercises the phone gesture.
  await page.waitForTimeout(1200);
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox(); expect(box).not.toBeNull();
  const cdp = await page.context().newCDPSession(page);
  const point = { x: box!.x + box!.width / 2, y: box!.y + Math.min(box!.height / 2, 25) };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.waitForTimeout(600);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await page.getByRole("button", { name: "Remind me", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Remind me" });
  await expect(sheet).toBeVisible();
  const [created] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reminders" && response.request().method() === "POST"),
    sheet.getByRole("button", { name: "In one hour" }).click(),
  ]);
  expect(created.status()).toBe(201);
  await expect(sheet).toBeHidden();
  await page.getByRole("button", { name: "Back to chats" }).click();
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /^Activity/ }).click();
  const activity = page.getByRole("dialog", { name: "Activity" });
  await expect(activity).toBeVisible();
  await activity.getByRole("tab", { name: "Reminders" }).click();
  const remove = activity.getByRole("button", { name: "Remove reminder" });
  await expect(remove.first()).toBeVisible();
  const [deleted] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reminders" && response.request().method() === "DELETE"),
    remove.first().click(),
  ]);
  expect(deleted.ok()).toBeTruthy();
  await activity.getByRole("button", { name: "Close", exact: true }).click();
  await page.goto(`/?chat=${chat!.id}`);
  await page.getByRole("button", { name: "Search in this chat" }).click();
  await page.getByRole("button", { name: "Media & links" }).click();
  const filters = page.getByRole("group", { name: "Media type" });
  await expect(filters).toBeVisible();
  await filters.getByRole("button", { name: "Links" }).click();
  const search = page.getByRole("textbox", { name: "Search captions and filenames" });
  await search.fill("example");
  await expect(search).toHaveValue("example");
  await expect(filters.getByRole("button", { name: "Links" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("multipart authorization binds intents to their owner, chat and file", async ({ page, browser }) => {
  await page.goto("/");
  const chat = (await listChats(page)).find((item) => item.type === "direct" && item.peer?.username === "mira");
  expect(chat).toBeTruthy();
  const input = { kind: "document", chatId: chat!.id, size: 12 * 1024 * 1024, type: "application/octet-stream", filename: "test.bin" };
  const init = await page.evaluate(async (body) => {
    const res = await fetch("/api/uploads/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  }, input);
  expect(init.status).toBe(200);
  const grant = { intentId: init.body.intentId, chatId: input.chatId, kind: input.kind, size: input.size, type: input.type };
  const post = (body: typeof grant) => page.evaluate(async (payload) => {
    const res = await fetch("/api/uploads/multipart", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    return res.status;
  }, body);
  expect(await post({ ...grant, kind: "photo" })).toBe(400);
  expect(await post({ ...grant, type: "image/png" })).toBe(400);
  expect(await post({ ...grant, chatId: "00000000-0000-4000-8000-000000000001" })).toBe(404);
  // The demo uses the DB backend, so even a valid intent cannot obtain a Blob credential.
  expect(await post(grant)).toBe(409);
  const peer = await browser.newContext({ storageState: STATE.peer });
  try {
    const peerPage = await peer.newPage(); await peerPage.goto("/");
    const status = await peerPage.evaluate(async (payload) => (await fetch("/api/uploads/multipart", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    })).status, grant);
    expect(status).toBe(404);
  } finally { await peer.close(); }
  const anonymous = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const guest = await anonymous.newPage(); await guest.goto("/login");
    const status = await guest.evaluate(async (payload) => (await fetch("/api/uploads/multipart", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    })).status, grant);
    expect(status).toBe(401);
  } finally { await anonymous.close(); }
});
