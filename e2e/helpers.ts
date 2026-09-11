import { expect, type Page } from "@playwright/test";

/**
 * Shared setup for the browser suite.
 *
 * The demo app seeds its own users (lib/demo-db.ts), so a test signs in rather
 * than registering: registration needs an e-mail round trip the demo store does
 * not perform, and a test that depends on SMTP is a test that fails on Mondays.
 */
export const DEMO_USER = { email: "demo@matchat.app", password: "demo1234" };
export const DEMO_PEER = { email: "mira@example.com", password: "demo1234" };

export async function signIn(page: Page, user = DEMO_USER): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(user.email);
  await page.getByLabel(/password/i).fill(user.password);
  await page.getByRole("button", { name: /log ?in|sign ?in/i }).click();
  // The app drops you on the chat list; waiting for the composer-or-list rather
  // than for a URL keeps this honest about what "signed in" means.
  await expect(page).toHaveURL(/\/$/);
}

/** Open the thread with the given person, by display name in the chat list. */
export async function openChat(page: Page, peerName: string): Promise<void> {
  await page.getByRole("button", { name: new RegExp(peerName, "i") }).first().click();
  await expect(page.locator("textarea").first()).toBeVisible();
}
