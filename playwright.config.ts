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
 * ── STATUS ──────────────────────────────────────────────────────────────────
 * For its first months this suite had never been run: no browser could be
 * installed where it was written, and five of its six tests turned out to click
 * controls that did not exist. It has since been run against the real app and
 * rewritten around the controls that do; every spec here has passed in Chromium.
 * The lesson is kept in the layout rather than in a comment: sign-in happens
 * once, in e2e/auth.setup.ts, and each spec starts from a saved session.
 *
 * The browser job in docs/ci.yml runs against a production demo build, with
 * Chromium installed explicitly. That workflow change is local until pushed and
 * run by GitHub; a local pass does not imply the remote job has passed.
 *
 * ── WHERE THE BROWSER COMES FROM ─────────────────────────────────────────────
 * By default Playwright uses the Chromium it downloads. Where that download is
 * blocked, point the suite at any Chromium or Chrome already on the machine:
 *
 *   E2E_CHROMIUM_PATH=/usr/bin/chromium npm run verify:e2e
 *   E2E_CHROMIUM_ARGS="--no-sandbox"    (containers that cannot sandbox)
 *
 * and E2E_BASE_URL points it at a server that is already running somewhere else.
 */
const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";

export default defineConfig({
  testDir: "./e2e",
  /* Each spec gets a clean browser context; nothing is shared between them. */
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  /* Two devices, a ten-second timer and a dev server compiling on first hit. */
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    /* A notification is a real UI event here, so let the page ask for one. */
    permissions: ["notifications"],
    locale: "en-GB",
    timezoneId: "Europe/London",
    launchOptions: {
      ...(process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {}),
      args: (process.env.E2E_CHROMIUM_ARGS ?? "").split(/\s+/).filter(Boolean),
    },
  },
  projects: [
    /* Signs each demo account in once and saves the session (e2e/auth.setup.ts). */
    { name: "setup", testMatch: /.*\.setup\.ts/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
    },
  ],
  /**
   * Boots the demo app: an in-memory Postgres with seeded users, no external
   * services. That is the right fixture for these tests because everything they
   * check happens client-side — encryption, timers, the service worker — and a
   * shared database would make the two-browser tests interfere with each other.
   */
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run dev:demo",
        url: "http://127.0.0.1:3000/api/health",
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: "ignore",
        stderr: "pipe",
      },
});
