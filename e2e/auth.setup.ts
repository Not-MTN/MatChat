import { expect, test as setup } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DEMO_PEER, DEMO_USER, STATE, apiGet, sessionStillValid, signIn, type DemoAccount } from "./helpers";

/**
 * Signs each account in ONCE, through the real form, and leaves the session
 * cookie where the specs pick it up (see STATE in helpers.ts).
 *
 * This is a test in its own right — it is the only place the suite types into
 * the login screen — and the fixture every other spec depends on.
 *
 * A session that is still good is reused rather than replaced. That is what
 * lets one spec be re-run forty times in an afternoon against a dev server that
 * is already up: the app allows eight sign-ins per account per ten minutes, and
 * a helper that spent one on every run would lock the developer out of their
 * own test. On a fresh server (CI, or after a restart — the demo store keeps
 * its sessions in memory) nothing is reusable and the form is always exercised.
 */
const ACCOUNTS: ReadonlyArray<[keyof typeof STATE, DemoAccount]> = [
  ["demo", DEMO_USER],
  ["peer", DEMO_PEER],
];

for (const [who, account] of ACCOUNTS) {
  setup(`${account.email} signs in through the form`, async ({ page, context }) => {
    const file = STATE[who];

    if (fs.existsSync(file)) {
      // Try the saved cookies in this browser — the same way the specs will use them.
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
        cookies?: Parameters<typeof context.addCookies>[0];
      };
      await context.addCookies(saved.cookies ?? []);
      if (await sessionStillValid(page)) {
        setup.info().annotations.push({
          type: "session reused",
          description: `${account.email} is still signed in on this server; the form was not exercised on this run`,
        });
        return;
      }
      await context.clearCookies();
    }

    await signIn(page, account);

    // The app answers for who it thinks this is — not just "some session".
    const me = await apiGet(page, "/api/me");
    expect(me.ok, `GET /api/me after signing in answered ${me.status}`).toBe(true);
    expect(JSON.stringify(me.body)).toContain(account.username);

    const { cookies } = await context.storageState();
    expect(cookies.some((c) => /session_token/.test(c.name)), "a session cookie was set").toBe(true);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ cookies, origins: [] }, null, 2));
  });
}
