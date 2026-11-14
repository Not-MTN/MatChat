import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo });

test("Persian selection translates navigation, settings and message composer without translating names", async ({ page }) => {
  await page.goto("/");
  const originalPrefs = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).prefs);
  try {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Settings Privacy/ }).click();
  await page.getByRole("button", { name: /Chat settings/ }).click();
  await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/api/settings" && r.request().method() === "PATCH"), page.getByRole("radio", { name: /فارسی/ }).click()]);
  await expect(page.locator("html")).toHaveAttribute("lang", "fa");
  await expect(page.getByText("زبان", { exact: true })).toBeVisible();
  await expect(page.getByText("پس‌زمینه گفت‌وگو", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "بستن تنظیمات" }).click();
  await expect(page.getByRole("button", { name: "منوی اصلی" })).toBeVisible();
  await expect(page.getByRole("button", { name: "گفت‌وگوها", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Mira Patel/ }).first().click();
  await expect(page.getByRole("textbox", { name: "پیام" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Mira Patel/ }).first()).toBeVisible();
  // Let the newly opened thread finish its initial scroll-to-bottom; scrolling
  // outside an open popover intentionally dismisses it.
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "پیوست و ارسال فایل" }).click();
  await page.getByRole("button", { name: "نظرسنجی", exact: true }).click({ timeout: 10000 });
  const poll = page.getByRole("dialog");
  await expect(poll.getByRole("heading", { name: "نظرسنجی جدید" })).toBeVisible();
  await expect(poll.getByRole("textbox", { name: "گزینه 1" })).toBeVisible();
  await expect(poll.getByRole("button", { name: "ساخت نظرسنجی" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(poll).not.toBeVisible();
  // Even text that happens to be a dictionary key is user content, not UI.
  await page.getByRole("textbox", { name: "پیام" }).fill("Save");
  await page.getByRole("textbox", { name: "پیام" }).press("Enter");
  await expect(page.locator("p").filter({ hasText: /^Save/ }).last()).toBeVisible();
  await page.getByRole("button", { name: "منوی اصلی" }).click();
  await page.locator("summary").filter({ hasText: "بیشتر" }).click();
  await page.getByRole("button", { name: /کشف کانال‌ها/ }).click();
  const directory = page.getByRole("dialog");
  await expect(directory.getByRole("heading", { name: "کشف کانال‌ها" })).toBeVisible();
  await expect(directory.getByRole("textbox", { name: "جست‌وجوی کانال‌ها" })).toBeVisible();
  await directory.getByRole("button", { name: "بستن" }).click();
  await page.getByRole("button", { name: "منوی اصلی" }).click();
  await page.getByRole("button", { name: /مخاطبان مخاطبان ذخیره‌شده/ }).click();
  const contacts = page.getByRole("dialog");
  await expect(contacts.getByRole("heading", { name: "مخاطبان" })).toBeVisible();
  await contacts.getByRole("button", { name: "یافتن" }).click();
  await expect(contacts.getByRole("textbox", { name: "جست‌وجوی افراد برای افزودن" })).toBeVisible();
  await contacts.getByRole("button", { name: "بستن مخاطبان" }).click();
  await page.getByRole("button", { name: "منوی اصلی" }).click();
  await page.getByRole("button", { name: /تنظیمات حریم خصوصی/ }).click();
  await page.getByRole("button", { name: /حریم خصوصی و امنیت/ }).click();
  await page.getByRole("button", { name: "گذرواژه و نشست‌ها" }).click();
  const security = page.getByRole("dialog");
  await expect(security.getByRole("heading", { name: "امنیت", exact: true })).toBeVisible();
  await expect(security.getByRole("button", { name: "افزودن کلید عبور" })).toBeVisible();
  await security.getByRole("button", { name: "بستن امنیت" }).click();
  } finally {
    await page.evaluate(async (prefs) => { await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefs: { ...(prefs ?? {}), language: prefs?.language ?? "en" } }) }); }, originalPrefs);
  }
});
