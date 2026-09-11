import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests — the layer the repo was missing.
 *
 * Everything in `npm run check` runs the real code, but in Node: React renders
 * into jsdom, crypto is Node's WebCrypto, and the database is PGlite. That
 * catches a great deal and it is fast, which is why it is the default. What it
 * structurally cannot catch is anything the browser itself provides:
 *
 *   • real timers, so a self-destruct countdown actually counts down instead of
 *     being asserted against a fake clock;
 *   • real layout and CSS, so "the banner is visible" means a person can see it;
 *   • a real service worker, so a notification action is dispatched rather than
 *     read out of the source file;
 *   • real WebCrypto in a page, so the key derivation runs on the implementation
 *     users actually get.
 *
 * That is what this suite is for. It is deliberately NOT part of `npm run check`:
 * it needs a Chromium binary, and a suite that fails for want of a download in a
 * browser-less container teaches people to ignore red. Run it where a browser
 * exists:
 *
 *   npx playwright install chromium
 *   npm run verify:e2e
 *
 * ── HONEST STATUS ────────────────────────────────────────────────────────────
 * These specs have never been executed in the environment they were written in —
 * both browser download hosts were unreachable there, so the binary could not be
 * installed. They typecheck and lint, and the flows they drive are the ones the
 * jsdom suite already exercises at the component level, but "it has not been run"
 * is not the same as "it passes". Treat the first run as a first run.
 */
export default defineConfig({
  testDir: "./e2e",
  /* Each spec gets a clean browser context; nothing is shared between them. */
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    /* A notification is a real UI event here, so let the page ask for one. */
    permissions: ["notifications"],
    locale: "en-GB",
    timezoneId: "Europe/London",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  /**
   * Boots the demo app: an in-memory Postgres with seeded users, no external
   * services. That is the right fixture for these tests because everything they
   * check happens client-side — encryption, timers, the service worker — and a
   * shared database would make the two-browser tests interfere with each other.
   */
  webServer: {
    command: "npm run dev:demo",
    url: "http://127.0.0.1:3000/api/health",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
