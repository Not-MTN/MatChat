import { expect, test, type Page } from "@playwright/test";
import {
  DEMO_PEER,
  DEMO_USER,
  STATE,
  composer,
  devicePublicKey,
  expectSecretReady,
  messageRow,
  openAs,
  openChat,
  openSecurityScreen,
  secretBanner,
  startSecretChat,
} from "./helpers";

/**
 * The parts of the secret-chat work that a jsdom render cannot prove.
 *
 * Every assertion here is about something the browser provides and the Node
 * harness fakes or skips: a real image painted and decoded by the browser, a
 * real countdown driven by a real clock, and real WebCrypto running in a page
 * rather than in Node's implementation.
 *
 * Each test brings two devices — two browser contexts with their own storage —
 * because a secret chat does not exist with one: the key that makes it readable
 * is derived from both sides' key pairs, and neither pair ever leaves the
 * device that generated it.
 */
test.use({ storageState: STATE.demo });

/** The Verify / Verified / "Identity changed" pill in the encrypted-chat strip. */
function verifyButton(page: Page) {
  return page
    .getByRole("main")
    .getByRole("button", { name: /^(Verify|Verified|Identity changed|Keys don't match)/ })
    .first();
}

/**
 * The tick on one of the sender's own rows: "Sent", or "Seen" once the other
 * side has read it. Either means the server's row has replaced the local one —
 * a row still in flight shows a clock, a failed one a retry button.
 */
function delivered(row: ReturnType<typeof messageRow>) {
  return row.getByRole("img", { name: /^(Sent|Seen)$/ });
}

test.describe("secret chat", () => {
  test("the verification code is a real image, and the other device can scan it", async ({
    page,
    browser,
  }) => {
    const chatId = await startSecretChat(page);

    // Mira's device publishes its key by opening the app; nothing is typed.
    const mira = await openAs(browser, "peer");
    try {
      await openChat(mira.page, chatId);
      await expect(secretBanner(mira.page)).toBeVisible();
      await expectSecretReady(page);
      await expectSecretReady(mira.page);

      await verifyButton(page).click();
      await expect(page.getByRole("heading", { name: "Verify identity" })).toBeVisible();

      const qr = page.locator("[data-verify-qr]");
      await expect(qr).toBeVisible();
      await expect(qr).toHaveAttribute("alt", /verification code/i);
      // A data URL means the code was drawn on this device. If this ever
      // becomes an http(s) URL, the safety number is being sent to a server to
      // be rendered and the test should fail loudly.
      const src = (await qr.getAttribute("src")) ?? "";
      expect(src).toMatch(/^data:image\/png;base64,/);
      // …and the browser really decoded it: a broken image has no size.
      const painted = await qr.evaluate((img) => {
        const el = img as HTMLImageElement;
        return { complete: el.complete, width: el.naturalWidth, height: el.naturalHeight };
      });
      expect(painted.complete).toBe(true);
      expect(painted.width).toBeGreaterThan(100);
      expect(painted.height).toBe(painted.width);

      // The claim "scannable", made the way the feature is used on a desktop:
      // a screenshot of the code as this screen painted it, handed to the other
      // device, which reads it out of the pixels with jsQR and compares it
      // with its own number for this chat.
      const screenshot = await qr.screenshot();
      await verifyButton(mira.page).click();
      await expect(mira.page.getByRole("heading", { name: "Verify identity" })).toBeVisible();
      await expect(mira.page.locator("[data-verify-qr]")).toBeVisible();
      const upload = mira.page.getByLabel("Upload a screenshot");

      // A picture with no code in it is refused, and says so.
      await upload.setInputFiles({
        name: "not-a-code.png",
        mimeType: "image/png",
        buffer: await page.getByRole("heading", { name: "Verify identity" }).screenshot(),
      });
      await expect(mira.page.locator('[data-verify-verdict="unreadable"]')).toBeVisible();

      await upload.setInputFiles({ name: "their-code.png", mimeType: "image/png", buffer: screenshot });
      const verdict = mira.page.locator('[data-verify-verdict="match"]');
      await expect(verdict).toBeVisible();
      await expect(verdict).toContainText(`${DEMO_USER.name}'s number for this chat`);

      // A matching scan pins the number, so the strip stops asking.
      await mira.page.getByRole("button", { name: "Close" }).click();
      await expect(verifyButton(mira.page)).toHaveText("Verified");
    } finally {
      await mira.context.close();
    }
  });

  test("a self-destructing message waits to be seen, then counts down on the real clock", async ({
    page,
    browser,
  }) => {
    const chatId = await startSecretChat(page);
    const mira = await openAs(browser, "peer");
    try {
      // Mira has the app open but is NOT looking at this chat. Her device has
      // published its key (so the message can be sealed for it); the message
      // itself has not been seen.
      await mira.page.goto("/");
      await expect(mira.page.getByRole("button", { name: "Main menu" })).toBeVisible();
      await expectSecretReady(page);

      // The timer is in the attachment menu; each selection advances its duration.
      const attach = page.getByRole("button", { name: "Attach and send files" });
      await attach.click();
      await page.getByRole("button", { name: /Self-destruct timer/ }).click();
      await expect(page.getByRole("status").filter({ hasText: "Self-destruct timer: 5s" })).toBeVisible();
      await attach.click();
      await page.getByRole("button", { name: /Self-destruct timer/ }).click();
      await expect(page.getByRole("status").filter({ hasText: "Self-destruct timer: 10s" })).toBeVisible();

      const text = `burns after reading ${Date.now()}`;
      await composer(page).fill(text);
      await composer(page).press("Enter");

      const sent = messageRow(page, text);
      await expect(sent).toBeVisible();
      await expect(sent.getByText("Timer starts when they view it")).toBeVisible();
      // The timer is spent by the send: the next message is an ordinary one.
      await expect(page.getByRole("status").filter({ hasText: "Self-destruct timer:" })).toHaveCount(0);

      // Unseen means the clock has not started. Three seconds of nobody looking
      // must leave a ten-second message exactly where it was.
      await page.waitForTimeout(3_000);
      await expect(sent).toBeVisible();
      await expect(sent.locator("[data-timed-countdown]")).toHaveCount(0);

      // Now she looks.
      await openChat(mira.page, chatId);
      const received = messageRow(mira.page, text);
      await expect(received).toBeVisible();
      const countdown = received.locator("[data-timed-countdown]");
      await expect(countdown).toBeVisible();

      // jsdom has timers but nothing that makes time visible; this is the one
      // behaviour in the feature that is only observable in a browser. Asserting
      // the exact tick would be flaky; asserting that it went DOWN is the claim.
      const seconds = async () => Number.parseInt((await countdown.textContent()) ?? "", 10);
      const first = await seconds();
      expect(first).toBeGreaterThan(0);
      expect(first).toBeLessThanOrEqual(10);
      await mira.page.waitForTimeout(2_100);
      const second = await seconds();
      expect(second).toBeLessThan(first);

      // The sender's copy is on the same clock, not on a guess.
      await expect(sent.locator("[data-timed-countdown]")).toBeVisible();

      // And when it runs out, the message is gone from both screens.
      await expect(received).toHaveCount(0, { timeout: 15_000 });
      await expect(sent).toHaveCount(0, { timeout: 15_000 });
      // Gone for good, not hidden: a reload fetches the thread again and the
      // server no longer has it to give.
      await openChat(mira.page, chatId);
      await expect(secretBanner(mira.page)).toBeVisible();
      await expect(messageRow(mira.page, text)).toHaveCount(0);
    } finally {
      await mira.context.close();
    }
  });

  test("both sides read what was sent, and it still arrives after the other person moves to a new browser", async ({
    page,
    browser,
  }) => {
    // The chat's basic promise, on real WebCrypto in two real profiles. It was
    // not kept: the sender's own bubble turned into the stored envelope as soon as
    // the server's copy replaced it, and the recipient's did the same whenever the
    // messages loaded before the list of the sender's devices.
    const chatId = await startSecretChat(page);
    const phone = await openAs(browser, "peer");
    let laptop: Awaited<ReturnType<typeof openAs>> | undefined;
    try {
      await openChat(phone.page, chatId);
      await expectSecretReady(phone.page);
      await expectSecretReady(page);

      const before = `sent before the move ${Date.now()}`;
      await composer(page).fill(before);
      await composer(page).press("Enter");
      await expect(messageRow(phone.page, before)).toBeVisible();
      // The sender's copy: still the words once the server has answered, and
      // still the words after a reload, when nothing is left in memory.
      await expect(delivered(messageRow(page, before))).toBeVisible();
      await openChat(page, chatId);
      await expectSecretReady(page);
      await expect(messageRow(page, before)).toBeVisible();

      // Mira opens the chat somewhere new: another profile, so another device
      // with its own key. Demo's tab is not told, and is not reloaded.
      laptop = await openAs(browser, "peer");
      await openChat(laptop.page, chatId);
      await expectSecretReady(laptop.page);
      // What was sent before the move was never sealed for this device. It says
      // so — a locked line, not a paragraph of base64.
      await expect(laptop.page.locator("[data-secret-locked]").first()).toBeVisible();
      await expect(laptop.page.getByRole("main")).not.toContainText('"per"');

      const after = `sent after the move ${Date.now()}`;
      await composer(page).fill(after);
      await composer(page).press("Enter");
      // The sender's list of her devices was out of date; the server refused the
      // first attempt and the app sealed it again. None of that is the sender's
      // business: the bubble is there, sent, and both of her devices can read it.
      await expect(messageRow(laptop.page, after)).toBeVisible();
      await expect(messageRow(phone.page, after)).toBeVisible();
      await expect(delivered(messageRow(page, after))).toBeVisible();
    } finally {
      await laptop?.context.close();
      await phone.context.close();
    }
  });

  test("a key backup restores this device's keys on a fresh profile", async ({ page, browser }) => {
    // The crypto round trip is covered by the Node suite; what only a browser
    // can show is the whole path a person takes — the code out of one profile's
    // screen, into another's, and the second profile ending up holding the
    // first one's key.
    const chatId = await startSecretChat(page);
    await expect.poll(() => devicePublicKey(page, chatId)).not.toBeNull();
    const original = await devicePublicKey(page, chatId);

    await openSecurityScreen(page);
    const security = page.getByRole("dialog", { name: "Security" });
    const passphrase = "correct horse battery";

    // Too short a passphrase is refused before anything is encrypted.
    await security.getByLabel("Backup passphrase", { exact: true }).fill("short");
    await security.getByRole("button", { name: "Create backup" }).click();
    await expect(page.getByText("Use at least 8 characters")).toBeVisible();
    await expect(page.locator("[data-key-backup]")).toHaveCount(0);

    await security.getByLabel("Backup passphrase", { exact: true }).fill(passphrase);
    await security.getByRole("button", { name: "Create backup" }).click();
    const code = page.locator("[data-key-backup]");
    await expect(code).toBeVisible();
    const blob = await code.inputValue();
    expect(blob.startsWith("MATCHAT-KEYS-V1:")).toBe(true);
    expect(blob.split(":")).toHaveLength(4);
    // What is on the screen is ciphertext: neither half of the key pair is in it.
    expect(blob).not.toContain(original!);

    // A second profile for the same person: same account, empty storage. Nothing
    // is carried over by the test itself — that is the point of the check.
    const fresh = await openAs(browser, "demo");
    try {
      await fresh.page.goto("/");
      await expect(fresh.page.getByRole("button", { name: "Main menu" })).toBeVisible();
      // A new device makes its own key for the chat the moment the app opens…
      await expect.poll(() => devicePublicKey(fresh.page, chatId)).not.toBeNull();
      const before = await devicePublicKey(fresh.page, chatId);
      // …which is why, without a backup, the other person is told the identity changed.
      expect(before).not.toBe(original);

      await openSecurityScreen(fresh.page);
      const freshSecurity = fresh.page.getByRole("dialog", { name: "Security" });
      await freshSecurity.getByText("Restore from a backup", { exact: true }).click();
      const restoreCode = freshSecurity.getByLabel("Backup code to restore");
      const restorePass = freshSecurity.getByLabel("Backup passphrase for restore");
      const restore = freshSecurity.getByRole("button", { name: "Restore", exact: true });

      // A wrong passphrase must be refused in the UI too, not only in the
      // module — and must leave the keys that were there alone.
      await restoreCode.fill(blob);
      await restorePass.fill("wrong passphrase");
      await restore.click();
      await expect(fresh.page.getByText("That backup could not be opened")).toBeVisible();
      expect(await devicePublicKey(fresh.page, chatId)).toBe(before);

      // So must a code that lost a character on the way.
      await restoreCode.fill(blob.slice(0, -2));
      await restorePass.fill(passphrase);
      await restore.click();
      await expect(fresh.page.getByText("That backup could not be opened").first()).toBeVisible();
      expect(await devicePublicKey(fresh.page, chatId)).toBe(before);

      await restoreCode.fill(blob);
      await restorePass.fill(passphrase);
      await restore.click();
      await expect(fresh.page.getByText(/^Restored\./)).toBeVisible();
      expect(await devicePublicKey(fresh.page, chatId)).toBe(original);

      // "Reload the app to pick the keys up" — and after the reload the device
      // still holds the restored key, rather than minting a new one over it.
      await fresh.page.reload();
      await fresh.page.goto("/");
      await expect(fresh.page.getByRole("button", { name: "Main menu" })).toBeVisible();
      await fresh.page.waitForTimeout(1_500);
      expect(await devicePublicKey(fresh.page, chatId)).toBe(original);
    } finally {
      await fresh.context.close();
    }
  });
});

// Named so a reader of a failure knows which seeded person the second device is.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    testInfo.annotations.push({
      type: "devices",
      description: `first: ${DEMO_USER.email} · second: ${DEMO_PEER.email} (secret chat) or ${DEMO_USER.email} with empty storage (key backup)`,
    });
  }
});
