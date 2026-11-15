import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import path from "node:path";

/**
 * Shared setup for the browser suite.
 *
 * The demo app seeds its own users (lib/demo-db.ts), so a test signs in rather
 * than registering: registration needs an e-mail round trip the demo store does
 * not perform, and a test that depends on SMTP is a test that fails on Mondays.
 */
export const DEMO_USER = {
  email: "demo@matchat.app",
  password: "demo1234",
  username: "demo",
  name: "Demo User",
};
export const DEMO_PEER = {
  email: "mira@example.com",
  password: "demo1234",
  username: "mira",
  name: "Mira Patel",
};
export type DemoAccount = typeof DEMO_USER;

/**
 * Where auth.setup.ts leaves each account's session, and where the specs pick
 * it up. One sign-in per account per run, for two reasons: the app allows eight
 * sign-ins per account per ten minutes (lib/rate-limit.ts), which a suite that
 * signs in before every test spends in two runs; and signing in is one thing to
 * prove, once, not the preamble of every other proof.
 *
 * The files hold the session COOKIE and nothing else — no localStorage. Secret
 * chat keys live in localStorage, so a context built from one of these is a
 * device that has never seen a secret chat, which is exactly the "fresh
 * profile" the key-backup test needs and the honest starting point for the rest.
 */
export const STATE = {
  demo: path.join(__dirname, ".auth", "demo.json"),
  peer: path.join(__dirname, ".auth", "peer.json"),
} as const;

/**
 * Resolves once React has attached to the element — the difference between a
 * control that is painted and one that works.
 *
 * The server sends finished HTML, so Playwright finds the login form long
 * before its submit handler exists (on `next dev`, seconds before). A click in
 * that window is a native form submit: the page reloads and the test fails on
 * something that is not a bug in what it was testing. React marks every element
 * it owns with a `__reactProps$…` key, which is the earliest reliable sign.
 */
export async function hydrated(page: Page, selector: string): Promise<void> {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((key) => key.startsWith("__reactProps$"));
  }, selector);
}

/** Sign in through the real form, the way a person does. */
export async function signIn(page: Page, user: DemoAccount = DEMO_USER): Promise<void> {
  await page.goto("/login");
  await hydrated(page, "form");
  // Exact names on purpose. /password/i also matches the "Show password" toggle
  // beside the field, and /sign in/i also matches "Sign in with a passkey".
  await page.getByLabel("Email", { exact: true }).fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // "Signed in" means the chat list is on screen, not that a URL changed.
  await expect(page.getByRole("button", { name: "Main menu" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/$/);
}

/**
 * Read one of the app's JSON endpoints AS THE PAGE: a fetch made by the
 * document, under the browser's own cookie rules.
 *
 * Deliberately not `page.request`. A production build marks its session cookie
 * `Secure` (`__Secure-matchat.session_token`). A browser still sends that to
 * http://127.0.0.1, because loopback counts as a secure context; Playwright's
 * request client does not, so every read came back 401 the moment the suite
 * was pointed at `next start` instead of `next dev`. Asking through the page
 * behaves the same against both.
 */
export async function apiGet<T = unknown>(
  page: Page,
  path: string
): Promise<{ ok: boolean; status: number; body: T | null }> {
  // A fetch needs a document from the app to be made from.
  if (!/^https?:/.test(page.url())) await page.goto("/login");
  return page.evaluate(async (target) => {
    const res = await fetch(target, { headers: { accept: "application/json" }, cache: "no-store" });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Not JSON (a redirect to a page, an empty body): the status is the answer.
    }
    return { ok: res.ok, status: res.status, body };
  }, path) as Promise<{ ok: boolean; status: number; body: T | null }>;
}

/** Whether this page's cookies still open the app (the demo store forgets everything on restart). */
export async function sessionStillValid(page: Page): Promise<boolean> {
  const me = await apiGet(page, "/api/me").catch(() => null);
  return !!me && me.ok;
}

type ChatRow = {
  id: string;
  type: string;
  peer?: { id: string; username?: string | null } | null;
};

/** The signed-in user's chats, from the app's own endpoint. */
export async function listChats(page: Page): Promise<ChatRow[]> {
  const res = await apiGet<{ chats?: ChatRow[] } | ChatRow[]>(page, "/api/chats");
  expect(res.ok, `GET /api/chats answered ${res.status}`).toBe(true);
  const body = res.body ?? [];
  return Array.isArray(body) ? body : (body.chats ?? []);
}

/**
 * Open a thread by id, the way a clicked notification does.
 *
 * Read from the API and deep-linked rather than found by its title in the list:
 * a secret chat with Mira and the ordinary chat with Mira have the same title,
 * and a test that opens whichever comes first is testing the sort order.
 */
export async function openChat(page: Page, chatId: string): Promise<void> {
  await page.goto(`/?chat=${chatId}`);
  await expect(composer(page)).toBeVisible({ timeout: 30_000 });
}

/** The message box of the open thread. */
export function composer(page: Page) {
  return page.getByRole("main").locator("textarea").first();
}

/**
 * Start (or re-open) the secret chat with `peer`, through the profile sheet —
 * the only place the app offers it. Returns the chat's id.
 *
 * The route is idempotent, so a second run against a server that is still up
 * lands in the same chat with a brand-new device key. The specs are written to
 * hold either way.
 */
export async function startSecretChat(page: Page, peer: DemoAccount = DEMO_PEER): Promise<string> {
  const direct = (await listChats(page)).find(
    (c) => c.type === "direct" && c.peer?.username === peer.username
  );
  expect(direct, `the demo store seeds a chat with ${peer.name}`).toBeTruthy();
  await openChat(page, direct!.id);

  // The thread header is the way into the profile sheet.
  await page.getByRole("button", { name: "Chat info" }).click();
  const start = page.getByRole("button", { name: /start secret chat/i });
  await expect(start).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/secret" && r.request().method() === "POST"
    ),
    start.click(),
  ]);
  expect(response.ok(), "POST /api/secret").toBe(true);
  const { id } = (await response.json()) as { id: string };
  await expect(secretBanner(page)).toBeVisible();
  return id;
}

/**
 * The row of one message in the open thread, found by its text.
 *
 * Scoped to message rows on purpose: the chat list repeats the latest message
 * as a preview, and "the text is on the page" would be satisfied by that.
 */
export function messageRow(page: Page, text: string) {
  return page.locator("[data-message-id]").filter({ hasText: text });
}

/** The strip under the header that marks a thread as end-to-end encrypted. */
export function secretBanner(page: Page) {
  return page.getByRole("main").getByText("End-to-end encrypted", { exact: true });
}

/** Both keys are published and this device has derived the shared one. */
export async function expectSecretReady(page: Page): Promise<void> {
  await expect(
    page.getByRole("main").getByText(/encrypted on your devices/)
  ).toBeVisible({ timeout: 20_000 });
}

/** A second person on a second device: their own context, their own storage. */
export async function openAs(
  browser: Browser,
  who: keyof typeof STATE
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ storageState: STATE[who] });
  const page = await context.newPage();
  return { context, page };
}

/**
 * This device's PUBLIC key for a chat, or null before it has one.
 *
 * Only the public half is read. It is the half the server is sent anyway, and
 * it is enough to tell two devices apart or to tell that they are now the same.
 */
export async function devicePublicKey(page: Page, chatId: string): Promise<string | null> {
  return page.evaluate((id) => {
    try {
      const ring = JSON.parse(window.localStorage.getItem("matchat.secretChatKeys.v1") ?? "{}") as Record<
        string,
        { pub?: unknown }
      >;
      const pub = ring[id]?.pub;
      return typeof pub === "string" && pub.length > 0 ? pub : null;
    } catch {
      return null;
    }
  }, chatId);
}

/** Main menu → Settings → Privacy & security → Password & sessions. */
export async function openSecurityScreen(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("button", { name: /^Privacy & security/ }).click();
  await page.getByRole("button", { name: /^Password & sessions/ }).click();
  await expect(page.getByRole("dialog", { name: "Security" }).getByRole("heading", { name: "Secret chat keys" })).toBeVisible();
}
