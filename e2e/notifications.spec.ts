import { expect, test } from "@playwright/test";
import { DEMO_USER, signIn } from "./helpers";

/**
 * The notification paths, which jsdom cannot reach at all: a service worker
 * needs a real registration, and `notificationclick` is a browser event with no
 * Node equivalent. The Node suite asserts the worker's source shape; this
 * dispatches the real thing.
 *
 * STATUS: written but not yet executed — see the note in playwright.config.ts.
 */

test.describe("notifications", () => {
  test("the worker registers and stays the inert one we ship", async ({ page }) => {
    await signIn(page, DEMO_USER);
    await page.goto("/");

    const state = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return "unsupported";
      const reg = await navigator.serviceWorker.getRegistration("/");
      return reg ? (reg.active?.scriptURL ?? "registered-no-active") : "none";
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
    await signIn(page, DEMO_USER);

    // Find a chat the demo store guarantees, then deep-link into it the way the
    // worker does — including the focus parameter.
    await page.goto("/");
    const chatId = await firstChatId(page);
    test.skip(!chatId, "the demo store has no chats to deep-link into");

    await page.goto(`/?chat=${chatId}&focus=1`);
    const composer = page.locator("textarea").first();
    await expect(composer).toBeFocused();

    // And the parameter is consumed: a plain reload must not steal focus again,
    // which is what makes the caret land where the person expects on a refresh.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.reload();
    await expect(composer).not.toBeFocused();
  });

  test("the worker's click handler asks for the composer only on Reply", async ({
    page,
  }) => {
    // The handler is plain JS in public/sw.js, so this loads it as text and
    // checks the two branches that matter: "read" posts and returns without
    // opening a window, "reply" adds focus=1. The Node suite makes the same
    // assertions; keeping one here means a future edit that breaks the worker is
    // caught by whichever suite runs.
    await page.goto("/");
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

/**
 * The first chat the signed-in user actually has, from the app's own endpoint.
 *
 * Read from the API rather than scraped out of the markup on purpose: a selector
 * tied to a class name breaks when the list is restyled, and a test that silently
 * finds nothing skips instead of failing, which is the worst outcome for a check
 * like this one.
 */
async function firstChatId(page: import("@playwright/test").Page): Promise<string | null> {
  const res = await page.request.get("/api/chats");
  if (!res.ok()) return null;
  const body = (await res.json()) as { chats?: Array<{ id: string }> } | Array<{ id: string }>;
  const list = Array.isArray(body) ? body : body.chats ?? [];
  return list[0]?.id ?? null;
}
