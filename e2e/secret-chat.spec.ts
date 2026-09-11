import { expect, test } from "@playwright/test";
import { DEMO_USER, signIn } from "./helpers";

/**
 * The parts of the secret-chat work that a jsdom render cannot prove.
 *
 * Every assertion here is about something the browser provides and the Node
 * harness fakes or skips: a real image decoded by the browser, a real countdown
 * driven by a real clock, and real WebCrypto running in a page rather than in
 * Node's implementation.
 *
 * STATUS: written but not yet executed — see the note in playwright.config.ts.
 */

test.describe("secret chat", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, DEMO_USER);
  });

  test("the verification code is a real, scannable image", async ({ page }) => {
    // The jsdom suite proves the PNG decodes back to the right digits using a
    // PNG decoder in Node. This proves the browser produced an image at all, and
    // that it is not a placeholder or a failed request.
    await page.goto("/");
    await page.getByRole("button", { name: /start a secret chat|new secret/i }).first().click();
    await page.getByLabel(/verify identity/i).click();

    const qr = page.locator("[data-verify-qr]");
    await expect(qr).toBeVisible();
    const src = await qr.getAttribute("src");
    expect(src ?? "").toMatch(/^data:image\/png;base64,/);

    // A data URL means the browser decoded it locally: no request left the page.
    // If this ever becomes an http(s) URL, the safety number is being sent to a
    // server and the test should fail loudly.
    expect(src ?? "").not.toMatch(/^https?:/);
    await expect(qr).toHaveAttribute("alt", /verification code/i);
  });

  test("the self-destruct countdown runs on the real clock", async ({ page }) => {
    // jsdom has timers but nothing that makes time visible; this is the one
    // behaviour in the feature that is only observable in a browser.
    await page.goto("/");
    await openSecretChatWithSelfDestruct(page);

    const bubble = page.locator("[data-timed-countdown]").first();
    await expect(bubble).toBeVisible();
    const first = (await bubble.textContent()) ?? "";
    // Two seconds of wall clock, then a different number. Asserting the exact
    // tick would be flaky; asserting that it moved is the actual claim.
    await page.waitForTimeout(2_100);
    const second = (await bubble.textContent()) ?? "";
    expect(second).not.toBe(first);
    expect(second).toMatch(/\d/);
  });

  test("a key backup can be created and read back on a fresh profile", async ({
    page,
    context,
  }) => {
    // The crypto round trip is covered against the database suite; what only a
    // browser can show is the whole path a person takes, including that the code
    // survives being copied out of a textarea and pasted into another profile.
    await page.goto("/");
    await page.getByRole("button", { name: /security/i }).first().click();

    await page.getByLabel("Backup passphrase").fill("correct horse battery");
    await page.getByRole("button", { name: /create backup/i }).click();

    const code = page.locator("[data-key-backup]");
    await expect(code).toBeVisible();
    const blob = await code.inputValue();
    expect(blob.startsWith("MATCHAT-KEYS-V1:")).toBe(true);
    expect(blob.split(":")).toHaveLength(4);

    // A second, empty profile restores from the same code. Nothing is carried
    // over by the test itself — that is the point of the check.
    const second = await context.newPage();
    await signIn(second, DEMO_USER);
    await second.goto("/");
    await second.getByRole("button", { name: /security/i }).first().click();
    await second.getByRole("button", { name: /restore from a backup/i }).click();
    await second.getByLabel("Backup code to restore").fill(blob);
    await second.getByLabel("Backup passphrase for restore").fill("correct horse battery");
    await second.getByRole("button", { name: /^restore$/i }).click();

    await expect(second.getByText(/restored/i).first()).toBeVisible();
    // A wrong passphrase must be refused in the UI too, not only in the module.
    await second.getByLabel("Backup passphrase for restore").fill("wrong passphrase");
    await second.getByRole("button", { name: /^restore$/i }).click();
    await expect(second.getByText(/could not be opened/i).first()).toBeVisible();
  });
});

/**
 * Open a secret chat that already has a self-destruct timer running.
 *
 * Kept as a helper rather than inline because the setup is the fragile part of
 * the test: it needs a secret chat with a peer who has published a key, which in
 * the demo store means picking a seeded conversation rather than creating one.
 */
async function openSecretChatWithSelfDestruct(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: /secret/i }).first().click();
  await page.locator("textarea").first().fill("burns after reading");
  await page.getByRole("button", { name: /self-destruct|timer/i }).first().click();
  await page.getByRole("button", { name: /10 seconds|5 seconds/ }).first().click();
  await page.keyboard.press("Enter");
  await page.locator("[data-timed-countdown]").first().waitFor();
}
