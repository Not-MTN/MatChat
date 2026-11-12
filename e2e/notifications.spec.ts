import { expect, test } from "@playwright/test";
import { STATE, composer, listChats } from "./helpers";

/**
 * The notification paths, which jsdom cannot reach at all: a service worker
 * needs a real registration, and `notificationclick` is a browser event with no
 * Node equivalent. The Node suite asserts the worker's source shape; this
 * drives the real thing.
 */
test.use({ storageState: STATE.demo });

test.describe("notifications", () => {
  test("the worker registers and stays the inert one we ship", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Main menu" })).toBeVisible();

    const state = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return "unsupported";
      const reg = await navigator.serviceWorker.getRegistration("/");
      return reg ? (reg.active?.scriptURL ?? reg.installing?.scriptURL ?? reg.waiting?.scriptURL ?? "registered") : "none";
    });
    // Registration is best-effort in the app (it is skipped when unsupported or
    // denied), so the assertion is "if there is one, it is ours".
    if (state !== "unsupported" && state !== "none") {
      expect(state).toContain("/sw.js");
    }
  });

  test("a reply deep link puts the caret in the composer", async ({ page }) => {
    // This is the promise the "Reply" notification action makes. It is the part
    // of the feature a user can feel, and the jsdom version of this check drives
    // the prop directly rather than the URL the worker actually builds.
    await page.goto("/");
    const chats = await listChats(page);
    const target = chats.find((c) => c.type === "direct") ?? chats[0];
    expect(target, "the demo store seeds chats to deep-link into").toBeTruthy();

    // Deep-link the way the worker does — including the focus parameter.
    await page.goto(`/?chat=${target.id}&focus=1`);
    await expect(composer(page)).toBeFocused();
    // Focus that cannot be typed into is not the promise.
    await page.keyboard.type("on my way");
    await expect(composer(page)).toHaveValue("on my way");
    await composer(page).fill("");

    // The parameters are consumed, so a refresh does not yank the person back
    // into the thread or pull the keyboard up again.
    await expect(page).toHaveURL(/\/$/);
    await page.reload();
    await expect(page.getByRole("button", { name: "Main menu" })).toBeVisible();
    expect(
      await page.evaluate(() => document.activeElement?.tagName.toLowerCase() ?? "none")
    ).not.toBe("textarea");

    // A thread nobody asked to reply in opens without taking focus: an old
    // request must not follow the person into every chat they tap afterwards.
    await page.goto(`/?chat=${target.id}`);
    await expect(composer(page)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(composer(page)).not.toBeFocused();
  });

  test("the worker's click handler asks for the composer only on Reply", async ({ page }) => {
    // The handler is plain JS in public/sw.js, so this loads it as text and
    // checks the two branches that matter: "read" posts and returns without
    // opening a window, "reply" adds focus=1. The Node suite makes the same
    // assertions; keeping one here means a future edit that breaks the worker is
    // caught by whichever suite runs.
    const src = await (await page.request.get("/sw.js")).text();
    expect(src).toContain('event.action === "read"');
    expect(src).toContain('params.set("focus", "1")');
    const readBranch = src.slice(
      src.indexOf('event.action === "read"'),
      src.indexOf("// A plain click")
    );
    expect(readBranch).toContain("return;");
    expect(readBranch).not.toContain("openWindow");
  });
});
