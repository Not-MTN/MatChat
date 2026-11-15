import { expect, test } from "@playwright/test";
import { STATE, listChats } from "./helpers";

test.use({ storageState: STATE.demo });

// The page is supplied a long API fixture so this exercises browser geometry,
// mounting, jumping, and the accessible non-windowed fallback without inserting
// hundreds of demo messages or consuming rate limits.
test("long threads window their rows and can jump to an old message", async ({ page }) => {
  await page.goto("/");
  const chat = (await listChats(page)).find((item) => item.type === "direct");
  expect(chat).toBeTruthy();
  const id = chat!.id;
  const ids = Array.from({ length: 240 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
  await page.route("**/api/messages?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("chatId") !== id) return route.continue();
    if (url.searchParams.has("after") || url.searchParams.has("before")) return route.fulfill({ json: [] });
    const response = await route.fetch();
    const original = await response.json();
    const template = Array.isArray(original) ? original[0] : null;
    if (!template) return route.fulfill({ response });
    const now = Date.now();
    const rows = ids.map((messageId, i) => ({ ...template, id: messageId, content: `Virtual fixture message ${i}`,
      type: "text", attachments: [], reactions: [], replyTo: null, replyToId: null, parentMessageId: null,
      deletedAt: null, timedSeconds: null, metadata: null, createdAt: new Date(now - (240 - i) * 60_000).toISOString() }));
    return route.fulfill({ json: rows });
  });
  await page.goto(`/?chat=${id}`);
  const thread = page.locator("[data-thread-scroll]");
  await expect(page.getByRole("button", { name: "Show all loaded messages" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => thread.locator("[data-message-id]").count()).toBeLessThan(100);
  await thread.evaluate((el) => { el.scrollTop = el.scrollHeight / 2; el.dispatchEvent(new Event("scroll")); });
  await expect.poll(async () => thread.locator("[data-message-id]").count()).toBeGreaterThan(0);
  await page.goto(`/?chat=${id}&m=${ids[40]}`);
  await expect(thread.locator(`[data-message-id="${ids[40]}"]`)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Show all loaded messages" }).click();
  await expect.poll(() => thread.locator("[data-message-id]").count()).toBe(240);
});

test("prepending history preserves the visible row and keyboard focus in a virtual thread", async ({ page }) => {
  await page.goto("/");
  const chat = (await listChats(page)).find((item) => item.type === "direct");
  expect(chat).toBeTruthy();
  const id = chat!.id;
  const ids = Array.from({ length: 290 }, (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
  let loadedOlder = false;
  await page.route("**/api/messages?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("chatId") !== id) return route.continue();
    if (url.searchParams.has("after")) return route.fulfill({ json: [] });
    const originalUrl = new URL(url); originalUrl.searchParams.delete("before"); originalUrl.searchParams.delete("beforeId");
    const response = await route.fetch({ url: originalUrl.toString() });
    const original = await response.json(); const template = Array.isArray(original) ? original[0] : null;
    if (!template) return route.fulfill({ response });
    const start = url.searchParams.has("before") ? 0 : 50;
    const end = url.searchParams.has("before") ? 50 : 290;
    if (url.searchParams.has("before")) {
      if (loadedOlder) return route.fulfill({ json: [] });
      loadedOlder = true;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    const base = Date.now() - 290 * 60_000;
    return route.fulfill({ json: ids.slice(start, end).map((messageId, offset) => ({ ...template, id: messageId,
      content: `Anchor fixture ${start + offset}`, type: "text", attachments: [], reactions: [], replyTo: null,
      replyToId: null, parentMessageId: null, deletedAt: null, timedSeconds: null, metadata: null,
      createdAt: new Date(base + (start + offset) * 60_000).toISOString() })) });
  });
  await page.goto(`/?chat=${id}`);
  const thread = page.locator("[data-thread-scroll]");
  await expect(page.getByRole("button", { name: "Show all loaded messages" })).toBeVisible({ timeout: 30_000 });
  const olderResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/messages" && new URL(response.url()).searchParams.has("before"));
  await thread.evaluate((el) => { el.scrollTop = 160; el.dispatchEvent(new Event("scroll")); });
  await expect.poll(() => loadedOlder).toBe(true);
  const anchor = await thread.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const node = [...el.querySelectorAll<HTMLElement>("[data-message-id]")].find((row) => row.getBoundingClientRect().bottom > top + 30);
    return node ? { id: node.dataset.messageId!, top: node.getBoundingClientRect().top - top } : null;
  });
  expect(anchor).not.toBeNull();
  await olderResponse;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const row = thread.locator(`[data-message-id="${anchor!.id}"]`);
  await page.waitForTimeout(1000);
  await expect(row).toBeVisible();
  const after = await row.evaluate((el) => el.getBoundingClientRect().top - el.closest("[data-thread-scroll]")!.getBoundingClientRect().top);
  expect(Math.abs(after - anchor!.top)).toBeLessThan(40);
  const focusable = row.locator("button").first();
  await expect(focusable).toHaveCount(1);
  await focusable.focus();
  await thread.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
  await expect(focusable).toBeFocused();
});
