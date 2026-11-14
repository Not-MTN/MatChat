import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo });

test("synced lyrics follow the existing player, seek, cache and support keyboard scrubbing", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/music/lyrics?*", async (route) => {
    requests++;
    await route.fulfill({ json: { syncedLyrics: "[00:00.00]Hello world\n[00:05.00]سلام دنیا\n[00:12.00]Last line", plainLyrics: null, instrumental: false } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await expect(page.locator("div[data-music-surface]")).toBeVisible();
  await page.getByRole("button", { name: "Play featured" }).click();
  await page.getByRole("button", { name: "Open full player" }).click();
  await page.getByRole("button", { name: "Show lyrics" }).click();
  const lines = page.locator("[data-lyric-line]");
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(1)).toHaveAttribute("dir", "rtl");
  await expect(lines.first()).toHaveAttribute("data-active", "true");
  await lines.nth(1).click();
  await expect(lines.nth(1)).toHaveAttribute("data-active", "true");
  await page.getByRole("button", { name: "Pause", exact: true }).last().click();
  const slider = page.locator("[data-full-player]").getByRole("slider", { name: "Seek" });
  await expect(slider).toHaveAccessibleName("Seek");
  await slider.focus();
  const before = Number(await slider.inputValue());
  await slider.press("ArrowRight");
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(before);
  await lines.first().click();
  await expect(lines.first()).toHaveAttribute("data-active", "true");
  // The expanded lyrics panel can push the scrubber below the viewport.
  // Pointer coordinates only hit it after scrolling it into view.
  await slider.scrollIntoViewIfNeeded();
  const bounds = await slider.boundingBox();
  expect(bounds).toBeTruthy();
  const total = Number(await slider.getAttribute("max"));
  // Aim well inside the final line, allowing for the range thumb's inset.
  const dest = Math.min(0.9, Math.max(0.6, 16000 / total));
  await page.mouse.move(bounds!.x + 2, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + bounds!.width * dest, bounds!.y + bounds!.height / 2);
  await expect(lines.first()).toHaveAttribute("data-active", "true");
  await page.mouse.up();
  await expect(lines.nth(2)).toHaveAttribute("data-active", "true");
  await page.getByRole("button", { name: "Hide lyrics" }).click();
  await page.getByRole("button", { name: "Show lyrics" }).click();
  await expect(lines).toHaveCount(3);
  expect(requests).toBe(1);
});

test("lyrics errors can be retried and plain text remains readable", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/music/lyrics?*", async (route) => {
    requests++;
    if (requests === 1) await route.fulfill({ status: 503, json: { error: "Unavailable" } });
    else await route.fulfill({ json: { syncedLyrics: null, plainLyrics: "خط اول\nخط دوم", instrumental: false } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("button", { name: "Play featured" }).click();
  await page.getByRole("button", { name: "Open full player" }).click();
  await page.getByRole("button", { name: "Show lyrics" }).click();
  await expect(page.getByText("Lyrics are temporarily unavailable.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("خط اول", { exact: true })).toBeVisible();
  await expect(page.getByText("خط دوم", { exact: true })).toBeVisible();
  expect(requests).toBe(2);
});

test("the lyrics endpoint requires authentication and validates requests", async ({ page, browser }) => {
  await page.goto("/");
  expect(await page.evaluate(async () => (await fetch("/api/music/lyrics?title=&artist=Band")).status)).toBe(400);
  const anonymous = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const guest = await anonymous.newPage();
    await guest.goto("/login");
    expect(await guest.evaluate(async () => (await fetch("/api/music/lyrics?title=Song&artist=Band")).status)).toBe(401);
  } finally { await anonymous.close(); }
});
