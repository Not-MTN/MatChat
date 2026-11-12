import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("two-step settings use a usable non-blocking form on a phone", async ({ page }) => {
  let nativeDialogs = 0;
  page.on("dialog", async (dialog) => { nativeDialogs++; await dialog.dismiss(); });
  let attempts = 0;
  await page.route("**/api/security/two-step", async (route) => {
    attempts++;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Test refusal" }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("button", { name: /^Privacy & security/ }).click();
  await page.getByRole("switch", { name: "Two-step verification" }).click();
  const password = page.getByLabel("Choose a two-step password");
  await expect(password).toHaveAttribute("type", "password");
  await password.fill("short");
  await page.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(page.locator("form").filter({ has: password }).getByRole("alert")).toContainText("at least 8 characters");
  expect(attempts).toBe(0);
  await password.fill("a test password");
  await page.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(page.locator("form").filter({ has: password }).getByRole("alert")).toHaveText("Test refusal");
  expect(attempts).toBe(1);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(password).toHaveCount(0);
  await page.getByRole("switch", { name: "Two-step verification" }).click();
  await expect(password).toHaveValue("");
  expect(nativeDialogs).toBe(0);
});

test("chat removal confirmation fits a phone and can be cancelled", async ({ page }) => {
  let deletes = 0;
  page.on("request", (request) => { if (request.method() === "DELETE" && /\/api\/chats\//.test(request.url())) deletes++; });
  let nativeDialogs = 0;
  page.on("dialog", async (dialog) => { nativeDialogs++; await dialog.dismiss(); });
  await page.goto("/");
  const row = page.locator('[title] button[aria-pressed]').first();
  await expect(row).toBeVisible();
  await row.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Remove chat?" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletes).toBe(0);
  expect(nativeDialogs).toBe(0);
});
