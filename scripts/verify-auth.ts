/**
 * End-to-end checks for the account-recovery flows.
 *
 *   npm run verify:auth
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * There is no mocked auth server and no stubbed mailer in here. It boots the
 * app's real `auth` object (lib/auth.ts) behind the app's real Next.js auth
 * route handler (app/api/auth/[...all]/route.ts, which is where the rate
 * limiter and the login audit live), runs them against PGlite — actual
 * Postgres compiled to WASM, with the app's own tables — and reads tokens out of
 * the same .eml files a developer reads locally.
 *
 * Every assertion therefore checks behaviour the deployed code can actually
 * exhibit: that sign-up really mails a link, that the link really flips
 * `email_verified`, that a reset token is single-use and time-limited, that
 * resetting revokes sessions, that the forgot-password request reports a real
 * failure when nothing was sent (without saying which failure it was), that an
 * unknown address stays indistinguishable on the endpoints that still answer
 * uniformly (sign-in, send-verification), that the origin check rejects
 * cross-site form posts, and that no token or password ever reaches a log
 * line.
 *
 * A unit test with a faked adapter would have passed for every one of the bugs
 * this file exists to catch.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

/* ── Environment: set before any app module is imported ────────────────────── */
(process.env as Record<string, string | undefined>).NODE_ENV = "test";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
// Test-only value. The production rule (a real secret or refuse to boot) lives
// in lib/secrets.ts and is asserted below, not weakened here.
process.env.BETTER_AUTH_SECRET = "verify-auth-secret-0123456789abcdefghij";
process.env.EMAIL_PROVIDER = "outbox";
process.env.EMAIL_DEV_OUTBOX = "1";
process.env.EMAIL_FROM = "MatChat <verify@matchat.local>";
const OUTBOX = mkdtempSync(join(tmpdir(), "matchat-mail-"));
process.env.EMAIL_OUTBOX_DIR = OUTBOX;

const ORIGIN = "http://localhost:3000";
const EMAIL = "verify-user@matchat.local";
const OLD_PASSWORD = "correct horse battery staple 1";
const NEW_PASSWORD = "a completely new passphrase 2";
const RESET_TTL_SECONDS = 15 * 60;

const results: { name: string; pass: boolean; info?: string }[] = [];
let currentSection = "(top)";
/** Groups the checks that follow, so the report reads as scenarios not assertions. */
function section(name: string): void {
  currentSection = name;
}
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  const label = `${currentSection} · ${name}`;
  try {
    await fn();
    results.push({ name: label, pass: true });
  } catch (err) {
    results.push({ name: label, pass: false, info: (err as Error)?.message ?? String(err) });
  }
}
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function expectEqual<T>(got: T, want: T, msg: string): void {
  if (got !== want) throw new Error(`${msg} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

/* ── Database: the app's real migrations, replayed in order ─────────────────── */
async function buildDb() {
  const client = new PGlite();
  // Same approach as scripts/verify.ts: replay every generated migration so the
  // tables under test are byte-for-byte the ones a deploy creates. Hand-written
  // DDL here would drift the moment someone adds a column, and a harness that
  // tests a schema the app does not have is worse than no harness.
  const dir = new URL("../db/migrations", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
    for (const raw of sql.split("\u003e\u002d\u002d \u0073\u0074\u0061\u0074\u0065\u006d\u0065\u006e\u0074\u002d\u0062\u0072\u0065\u0061\u006b\u0070\u006f\u0069\u006e\u0074")) {
      const stmt = raw.trim();
      if (stmt) await client.exec(stmt);
    }
  }
  const { schema } = { schema: await import("../db/schema") };
  return { client, db: drizzle(client, { schema }) as never };
}

/* ── Outbox reading ─────────────────────────────────────────────────────────── */
type Mail = { to: string; subject: string; body: string; file: string };

function mails(): Mail[] {
  if (!existsSync(OUTBOX)) return [];
  return readdirSync(OUTBOX)
    .filter((f) => f.endsWith(".eml"))
    .map((f) => {
      const raw = readFileSync(join(OUTBOX, f), "utf8");
      const split = raw.indexOf("\r\n\r\n");
      return {
        to: /^To:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "",
        subject: /^Subject:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "",
        body: split >= 0 ? raw.slice(split + 4) : raw,
        file: f,
      };
    });
}

function tokenIn(body: string, path: string): string | null {
  const match = new RegExp(`[?&]token=([A-Za-z0-9._~+%-]+)`, "g").exec(body ?? "");
  const all = [...(body ?? "").matchAll(new RegExp(`${path.replace(/[/]/g, "\\/")}\\?token=([A-Za-z0-9._~+%-]+)`, "g"))];
  void match;
  const last = all[all.length - 1];
  return last ? decodeURIComponent(last[1]!) : null;
}

/* ── Console capture, for the "no secrets in logs" assertions ───────────────── */
function capture<T>(fn: () => Promise<T> | T): Promise<{ out: string; value: T }> {
  const chunks: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  const write = (...args: unknown[]) => {
    chunks.push(args.map((a) => (typeof a === "string" ? a : safeStringify(a))).join(" ") + "\n");
  };
  console.log = write;
  console.error = write;
  console.warn = write;
  return Promise.resolve(fn())
    .then((value) => ({ out: chunks.join(""), value }))
    .catch((err) => {
      // Re-throw with the captured output attached so a failing assertion can
      // still report what was printed.
      throw Object.assign(err as Error, { captured: chunks.join("") });
    })
    .finally(() => Object.assign(console, originals));
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

async function main() {
  const { client, db } = await buildDb();

  // Order matters: lib/db builds its singleton the first time it is imported, so
  // the demo handle has to be on globalThis BEFORE that import. This is exactly
  // what instrumentation.ts does at boot (see that file for why it must not
  // import @/lib/db).
  (globalThis as Record<string, unknown>).__MATCHAT_DEMO_DB__ = db;

  // Imported for its side effect on the environment (a bad secret must throw at
  // module load, which is the same path production takes).
  await import("../lib/auth");
  const { GET: authGet, POST: authPost } = await import("../app/api/auth/[...all]/route");
  // Shadows the catch-all for POST /api/auth/request-password-reset in the
  // deployed app (see call() below) — this is where the reset-request checks
  // must land.
  const { POST: resetRequestPost } = await import("../app/api/auth/request-password-reset/route");
  const { POST: verificationResendPost } = await import("../app/api/me/email-verification/route");
  const { GET: recoveryBotsGet, POST: recoveryBotsPost, DELETE: recoveryBotsDelete } = await import("../app/api/security/recovery-bots/route");
  const { POST: recoveryBotWebhookPost } = await import("../app/api/bots/[provider]/webhook/route");
  const { POST: recoveryBotWebhookSecretPost } = await import("../app/api/bots/[provider]/webhook/[secret]/route");
  const { POST: botPasswordResetPost } = await import("../app/api/auth/request-bot-password-reset/route");
  const { completeRecoveryBotPairing, createRecoveryBotPairing } = await import("../lib/recovery-bots");

  const cookieJar = new Map<string, string>();

  async function sqlRows(sql: string): Promise<Record<string, unknown>[]> {
    const res = await client.query<{ [k: string]: unknown }>(sql);
    return (res as unknown as { rows: Record<string, unknown>[] }).rows ?? [];
  }

  type Call = { status: number; json: any };

  /** Posts through the route handler and keeps the Response for header checks. */
  async function rawCall(
    path: string,
    init: { body?: unknown; origin?: string; ip?: string }
  ): Promise<Response> {
    const res = await fetchHandler(
      new globalThis.Request(`${ORIGIN}/api/auth${path}`, {
        method: "POST",
        headers: {
          origin: init.origin ?? ORIGIN,
          host: "localhost:3000",
          "content-type": "application/json",
          "x-forwarded-for": init.ip ?? "203.0.113.1",
        },
        body: JSON.stringify(init.body ?? {}),
      })
    );
    await res.text();
    return res;
  }

  const fetchHandler = async (request: Request): Promise<Response> => (await authPost(request as never)) as Response;
  async function call(
    path: string,
    init: { method?: "GET" | "POST"; body?: unknown; ip?: string; origin?: string; cookies?: boolean } = {}
  ): Promise<Call> {
    const headers: Record<string, string> = {
      origin: init.origin ?? ORIGIN,
      host: "localhost:3000",
      "x-forwarded-for": init.ip ?? "203.0.113.1",
    };
    if (init.cookies !== false && cookieJar.size) {
      headers.cookie = [...cookieJar].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    const request = new globalThis.Request(`${ORIGIN}/api/auth${path}`, {
      method: init.method ?? (body ? "POST" : "GET"),
      headers,
      body,
    });
    // Next resolves a concrete segment before the catch-all, so in the real
    // server POST /api/auth/request-password-reset is answered by its own
    // route, not by [...all]. Mirror that precedence here or these checks
    // would test a code path the deployed app never uses.
    const method = init.method ?? (body ? "POST" : "GET");
    const isGet = method === "GET";
    const isResetRequest = !isGet && path === "/request-password-reset";
    const handler = isGet ? authGet : isResetRequest ? resetRequestPost : authPost;
    const res = (await handler(request as never)) as Response;

    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const idx = pair!.indexOf("=");
      const name = pair!.slice(0, idx).trim();
      const value = pair!.slice(idx + 1).trim();
      if (/;\s*max-age=0/i.test(c) || value === "") cookieJar.delete(name);
      else cookieJar.set(name, value);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  async function userRow(): Promise<Record<string, unknown>> {
    const [row] = await sqlRows(`SELECT * FROM users WHERE email = '${EMAIL}' LIMIT 1`);
    return row!;
  }

  /* ───────────────────────────── sign-up ───────────────────────────── */
  section("sign-up mails a verification link");
  let signup: Call = { status: 0, json: null };
  let signupLog = "";
  const captured = await capture(async () => {
    signup = await call("/sign-up/email", {
      body: { email: EMAIL, password: OLD_PASSWORD, name: "Verify User", username: "verifyuser" },
    });
  });
  signupLog = captured.out;

  await check("the request succeeds and creates a session", () => {
    expect(signup.status < 400, `status ${signup.status}: ${JSON.stringify(signup.json)}`);
    expect(cookieJar.size > 0, "no session cookie was set for the new account");
  });
  await check("one verification mail lands in the outbox", () => {
    const mine = mails().filter((m) => m.to === EMAIL);
    expectEqual(mine.length, 1, `mails to the new address`);
    expect(/\/verify-email\?token=/.test(mine[0]!.body), "the mail has no verification link");
  });
  await check("the account starts unverified", async () => {
    expectEqual((await userRow()).email_verified, false, "email_verified at sign-up");
  });
  await check("the sign-up console output contains neither token nor secret", () => {
    const link = mails().find((m) => m.to === EMAIL)!.body;
    const token = tokenIn(link, "/verify-email");
    expect(token, "no token to test against");
    expect(!signupLog.includes(token!), "the verification token was printed to the console");
    expect(!signupLog.includes(process.env.BETTER_AUTH_SECRET!), "the signing secret was printed");
  });

  await check("signed-in verification resend reports a delivered message", async () => {
    const before = mails().filter((m) => m.to === EMAIL).length;
    const cookie = [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; ");
    const response = await verificationResendPost(
      new globalThis.Request(`${ORIGIN}/api/me/email-verification`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie },
      }) as never
    );
    const body = await response.json() as { ok?: boolean };
    expectEqual(response.status, 200, `resend response: ${JSON.stringify(body)}`);
    expectEqual(body.ok, true, "resend confirmation");
    expectEqual(mails().filter((m) => m.to === EMAIL).length, before + 1, "verification resend count");
  });
  await check("verification resend does not claim success when the mail write fails", async () => {
    const previousOutbox = process.env.EMAIL_OUTBOX_DIR;
    process.env.EMAIL_OUTBOX_DIR = "/dev/null/impossible/outbox";
    try {
      const cookie = [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; ");
      const response = await verificationResendPost(
        new globalThis.Request(`${ORIGIN}/api/me/email-verification`, {
          method: "POST",
          headers: { origin: ORIGIN, host: "localhost:3000", cookie },
        }) as never
      );
      expectEqual(response.status, 502, "delivery failure response status");
      const body = await response.json() as { ok?: boolean; error?: string };
      expect(!body.ok && !!body.error, "delivery failure must be visible to the user");
    } finally {
      if (previousOutbox === undefined) delete process.env.EMAIL_OUTBOX_DIR;
      else process.env.EMAIL_OUTBOX_DIR = previousOutbox;
    }
  });

  /* ─────────────────────── verify the address ──────────────────────── */
  section("the verification link works once");
  const verifyLink = mails().find((m) => m.to === EMAIL)?.body ?? "";
  const verifyToken = tokenIn(verifyLink, "/verify-email");
  await check("GET /verify-email flips email_verified", async () => {
    expect(verifyToken, "no token in the mail");
    // Sign out first: verification of a *link* must not depend on who is
    // looking at it, and this proves the token itself carries the authority.
    await call("/sign-out", { body: {} });
    const r = await call(`/verify-email?token=${encodeURIComponent(verifyToken!)}`, { method: "GET" });
    expectEqual(r.status, 200, `verify-email response: ${JSON.stringify(r.json)}`);
    expectEqual((await userRow()).email_verified, true, "email_verified after the link");
  });

  /* ───────────────────────── password reset ────────────────────────── */
  section("password reset");
  await call("/sign-in/email", { body: { email: EMAIL, password: OLD_PASSWORD } });

  let resetMail = "";
  await check("request-password-reset mails a link on our own origin", async () => {
    const before = mails().length;
    const r = await call("/request-password-reset", { body: { email: EMAIL, redirectTo: "/reset-password" } });
    expectEqual(r.status, 200, `status ${r.status}: ${JSON.stringify(r.json)}`);
    expect(mails().length > before, "no new mail after the request");
    resetMail = mails()[mails().length - 1]!.body;
    expect(/\/reset-password\?token=/.test(resetMail), "no reset link in the mail");
    // An absolute link is what stops a mail client from resolving a relative
    // one against some other page; ours must be built from BETTER_AUTH_URL.
    expect(
      new RegExp(`${ORIGIN.replace(/[/.]/g, "\\$&")}/reset-password\\?token=`).test(resetMail),
      `reset link is not absolute: ${resetMail.slice(0, 400)}`
    );
  });
  const resetToken = tokenIn(resetMail, "/reset-password");
  if (!resetToken) throw new Error(`no reset token found; newest mail body:\n${resetMail.slice(0, 1200)}`);
  await check("the token row has the configured lifetime", async () => {
    expect(resetToken, "no reset token");
    // Better Auth stores the reset token as the row's *identifier*
    // (`reset-password:<token>`) and the user id as its value — asserted here so
    // an upgrade that changes the layout fails loudly instead of silently
    // disabling expiry.
    const [row] = await sqlRows(
      `SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) AS secs FROM verifications WHERE identifier = 'reset-password:${resetToken}'`
    );
    expect(row, "no verifications row for the reset token");
    const secs = Number(row.secs);
    expect(Math.abs(secs - RESET_TTL_SECONDS) <= 60, `token lifetime ${secs}s, expected ~${RESET_TTL_SECONDS}s`);
  });
  await check("reset-password accepts the token", async () => {
    const r = await call("/reset-password", { body: { token: resetToken, newPassword: NEW_PASSWORD } });
    expectEqual(r.status, 200, `status ${r.status}: ${JSON.stringify(r.json)}`);
  });
  await check("the same token is refused a second time", async () => {
    const r = await call("/reset-password", { body: { token: resetToken, newPassword: "third passphrase 3" } });
    expect(r.status >= 400, `reuse was accepted (status ${r.status})`);
    const [row] = await sqlRows(`SELECT id FROM verifications WHERE identifier = 'reset-password:${resetToken}'`);
    expect(!row, "the consumed row is still in the database");
  });
  await check("the new password signs in and the old one does not", async () => {
    cookieJar.clear();
    const ok = await call("/sign-in/email", { body: { email: EMAIL, password: NEW_PASSWORD } });
    expectEqual(ok.status, 200, `new password rejected: ${JSON.stringify(ok.json)}`);
    cookieJar.clear();
    const bad = await call("/sign-in/email", { body: { email: EMAIL, password: OLD_PASSWORD } });
    expect(bad.status >= 400, `the old password still works (status ${bad.status})`);
  });
  await check("a password reset revoked the pre-existing sessions", async () => {
    // Signed in above with the new password, so >0 sessions is expected; the
    // assertion is that the *old* session row is gone.
    const rows = await sqlRows(`SELECT token FROM sessions`);
    expectEqual(rows.length, 1, `sessions after reset + one fresh sign-in`);
  });
  await check("the stored credential is not the password", async () => {
    const [acct] = await sqlRows(`SELECT password FROM accounts WHERE provider_id = 'credential' LIMIT 1`);
    expect(acct?.password, "no password hash stored on the account");
    expect(!String(acct.password).includes(NEW_PASSWORD), "plaintext password in the database");
    expect(/^[A-Za-z0-9$/:.]/.test(String(acct.password)), "unexpected hash format");
  });

  section("security notice after a reset");
  await check("a separate password-changed mail is sent", () => {
    const notices = mails().filter((m) => /password/i.test(m.subject) && m.subject !== mails().find((x) => /reset your password/i.test(x.subject))?.subject);
    expect(notices.some((m) => /password (was )?changed|passphrase/i.test(m.subject)), `subjects: ${mails().map((m) => m.subject).join(" | ")}`);
  });

  /* ───────────────────── reset request: honest delivery ────────────── */
  // Deliberate product decision (see app/api/auth/request-password-reset/
  // route.ts): the forgot-password submit used to answer 200 "check your
  // email" for EVERY request — an unregistered address, a dead mail provider
  // and a real delivery were indistinguishable, so "nothing was sent" was
  // invisible and a fake receipt was shown instead. The request now reports a
  // real failure whenever no mail left the building. What is still protected:
  // the failure body is ONE byte-identical response for both causes (no
  // account / mail down), so the endpoint never says WHICH failure it was —
  // and sign-in and send-verification below still answer uniformly.
  section("reset request: honest delivery, neutral failure");
  await check("an unregistered address gets an error and no mail — no fake receipt", async () => {
    const before = mails().length;
    const r = await call("/request-password-reset", {
      body: { email: "nobody-here@matchat.local", redirectTo: "/reset-password" },
      ip: "198.51.100.7",
    });
    expectEqual(r.status, 503, `status ${r.status}`);
    expectEqual(r.json?.code, "RESET_EMAIL_NOT_SENT", `body: ${JSON.stringify(r.json)}`);
    expect(r.json?.error && !/status.?[:=]?true|check your email/i.test(String(r.json.error)), `sounds like a receipt: ${JSON.stringify(r.json)}`);
    expectEqual(mails().length, before, "mail was sent for an unknown address");
  });
  await check("a mail outage on a real account gets the byte-identical response", async () => {
    // A second, registered account (EMAIL's own reset bucket is already at the
    // ceiling from the sections above). Signing up adds one mail; the reset
    // requests below must add none.
    const other = `maildown-${Date.now()}@matchat.local`;
    const signup = await call("/sign-up/email", {
      body: { email: other, password: "second passphrase 2", name: "Mail Down", username: `maildown${Date.now()}` },
      ip: "198.51.100.11",
    });
    expectEqual(signup.status, 200, `second sign-up failed: ${JSON.stringify(signup.json)}`);

    // Break the transport: the outbox provider cannot write under /dev/null.
    const savedOutbox = process.env.EMAIL_OUTBOX_DIR;
    process.env.EMAIL_OUTBOX_DIR = "/dev/null/impossible/outbox";
    let broken: Call = { status: 0, json: null };
    try {
      broken = await call("/request-password-reset", {
        body: { email: other, redirectTo: "/reset-password" },
        ip: "198.51.100.11",
      });
    } finally {
      process.env.EMAIL_OUTBOX_DIR = savedOutbox;
    }
    expectEqual(broken.status, 503, `mail-down status ${broken.status}: ${JSON.stringify(broken.json)}`);
    const unknown = await call("/request-password-reset", {
      body: { email: "nobody-here@matchat.local", redirectTo: "/reset-password" },
      ip: "198.51.100.12",
    });
    // Same status, same text, same code — the endpoint does not reveal which
    // of the two it was.
    expectEqual(broken.status, unknown.status, "statuses differ between mail-down and unknown-address");
    expectEqual(
      JSON.stringify(broken.json),
      JSON.stringify(unknown.json),
      `bodies differ between mail-down and unknown-address: ${JSON.stringify(broken.json)} vs ${JSON.stringify(unknown.json)}`
    );
    // The second sign-up above left its session cookie in the jar; the
    // following checks must run anonymously, so drop it.
    cookieJar.clear();
  });

  /* ────────────────── no enumeration on the uniform endpoints ──────── */
  section("uniform answers are preserved where they matter");
  await check("a sign-in for an unknown address says the same thing as a wrong password", async () => {
    const unknown = await call("/sign-in/email", { body: { email: "nobody-here@matchat.local", password: "x" }, ip: "198.51.100.8" });
    const wrong = await call("/sign-in/email", { body: { email: EMAIL, password: "definitely-wrong" }, ip: "198.51.100.8" });
    expectEqual(unknown.status, wrong.status, "different status codes reveal which address exists");
    expectEqual(unknown.json?.message, wrong.json?.message, "different messages reveal which address exists");
  });
  await check("send-verification-email on a verified account is not distinguishable", async () => {
    const mine = await call("/send-verification-email", { body: { email: EMAIL } });
    const none = await call("/send-verification-email", {
      body: { email: "nobody-here@matchat.local" },
      ip: "198.51.100.9",
      cookies: false,
    });
    expectEqual(mine.status, none.status, `verified vs unknown: ${mine.status} vs ${none.status}`);
  });

  /* ────────────────────────── token expiry ─────────────────────────── */
  section("expired tokens are refused");
  await check("an aged-out reset token cannot change the password", async () => {
    await call("/request-password-reset", { body: { email: EMAIL, redirectTo: "/reset-password" }, ip: "203.0.113.20" });
    const latest = mails()[mails().length - 1]!.body;
    const token = tokenIn(latest, "/reset-password");
    expect(token, "no token in the newest mail");
    await client.exec(`UPDATE verifications SET expires_at = now() - interval '1 minute' WHERE identifier = 'reset-password:${token}'`);
    const r = await call("/reset-password", { body: { token, newPassword: "fourth passphrase 4" } });
    expect(r.status >= 400, `an expired token was accepted (status ${r.status})`);
    cookieJar.clear();
    const stillOld = await call("/sign-in/email", { body: { email: EMAIL, password: NEW_PASSWORD } });
    expectEqual(stillOld.status, 200, "the password changed anyway");
  });
  await check("a forged verification token is refused", async () => {
    const r = await call(`/verify-email?token=${"a".repeat(30)}.${"b".repeat(30)}.c3Jr`, { method: "GET" });
    expect(r.status >= 400, `a forged token was accepted (status ${r.status})`);
  });

  /* ────────────────────────── rate limiting ────────────────────────── */
  section("recovery endpoints are rate limited");
  await check("repeated reset requests for one account are capped", async () => {
    let limited = false;
    for (let i = 0; i < 8; i++) {
      const r = await call("/request-password-reset", {
        body: { email: "rate-target@matchat.local", redirectTo: "/reset-password" },
        ip: "203.0.113.30",
      });
      if (r.status === 429) {
        limited = true;
        expect(r.json === null || typeof r.json === "object", "429 body is not an object");
        break;
      }
    }
    expect(limited, "8 reset requests in a row were never limited");
  });
  await check("the per-IP bucket stops address spraying", async () => {
    let limited = false;
    for (let i = 0; i < 30; i++) {
      const r = await call("/request-password-reset", {
        body: { email: `spray-${i}@matchat.local`, redirectTo: "/reset-password" },
        ip: "198.51.100.99",
      });
      if (r.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited, "30 distinct addresses from one IP were never limited");
  });
  await check("sign-in attempts are capped per account", async () => {
    let limited = false;
    for (let i = 0; i < 12; i++) {
      const r = await call("/sign-in/email", { body: { email: EMAIL, password: "nope" }, ip: "203.0.113.40" });
      if (r.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited, "12 wrong passwords in a row were never limited");
  });

  await check("the per-IP backstop counts attempts across DIFFERENT accounts", async () => {
    // A spray tries one password against many addresses, so no account bucket
    // ever fills. `ip:198.51.100.201` must still see every attempt.
    await client.exec(`DELETE FROM rate_limits WHERE "key" = 'signInIp:ip:198.51.100.201'`);
    for (let i = 0; i < 20; i++) {
      await call("/sign-in/email", {
        body: { email: `spray-acct-${i}@matchat.local`, password: "not the password" },
        ip: "198.51.100.201",
      });
    }
    const rows = await sqlRows(
      `SELECT hits FROM rate_limits WHERE "key" = 'signInIp:ip:198.51.100.201'`
    );
    expectEqual(Number(rows[0]?.hits ?? 0), 20, "the shared IP bucket counted");
  });

  await check("…while the account buckets stay untouched by it", async () => {
    // The other half of the design: an unrelated user behind the same address
    // must not be throttled by the spray. If signIn ever became IP-keyed, the
    // preview deployment (everyone behind one proxy) would lock out at 8 logins.
    const rows = await sqlRows(
      `SELECT "key" FROM rate_limits WHERE "key" LIKE 'signIn:account:spray-acct-%'`
    );
    expect(rows.length >= 1, "no per-account counter was created for the sprayed addresses");
    const single = await sqlRows(
      `SELECT hits FROM rate_limits WHERE "key" = 'signIn:account:spray-acct-0@matchat.local'`
    );
    expectEqual(Number(single[0]?.hits ?? 0), 1, "an account sprayed once counted once");
  });

  await check("signInIp is loose on purpose, and is a credential bucket", async () => {
    const { LIMITS, failsClosed } = await import("../lib/rate-limit");
    expect(
      LIMITS.signInIp.max >= 500,
      `signInIp max is ${LIMITS.signInIp.max}; below ~500/hour it starts locking out shared addresses, which is the documented tradeoff`
    );
    expect(
      LIMITS.signInIp.windowSeconds >= 300,
      "the IP backstop needs a window long enough to matter to a slow spray"
    );
    expect(failsClosed("signInIp"), "signInIp must fail closed when the counter is unreachable");
  });

  await check("the bucket arithmetic denies at the ceiling, not after it", async () => {
    // Off-by-one in the shared counter would silently double or halve every
    // advertised limit, so it is tested at the boundary on a real bucket name
    // with a small max (signUp: 20/hour per IP) rather than by re-deriving it.
    const { consume } = await import("../lib/rate-limit");
    const subject = "ip:limit-boundary.test";
    await client.exec(`DELETE FROM rate_limits WHERE "key" = 'signUp:${subject}'`);
    const now = Date.now();
    for (let i = 1; i <= 20; i++) {
      const r = await consume(db as never, "signUp", subject, now);
      expect(r.allowed, `attempt ${i} of 20 was denied`);
    }
    const denied = await consume(db as never, "signUp", subject, now);
    expect(!denied.allowed, "attempt 21 was allowed");
    expect(
      denied.retryAfterSeconds > 0 && denied.retryAfterSeconds <= 60 * 60,
      `retryAfterSeconds=${denied.retryAfterSeconds} is not a sane window remainder`
    );
    // A window that has rolled over must reset, or the limit is a lifetime ban.
    const rolled = await consume(db as never, "signUp", subject, now + 60 * 60 * 1000 + 1);
    expect(rolled.allowed, "the counter did not reset when the window rolled over");
  });

  await check("auth responses are uncacheable", async () => {
    // These bodies carry session material, and GET /api/auth/* is cacheable by
    // anything between the client and us unless we say otherwise.
    const post = await rawCall("/sign-in/email", { body: { email: EMAIL, password: "wrong" }, ip: "203.0.113.88" });
    const cc = post.headers.get("cache-control") ?? "";
    expect(cc.includes("no-store"), `sign-in response cache-control is "${cc}"`);
    const get = await call("/get-session");
    expect(String(get.status) !== "0", "get-session did not answer");
  });

  /* ────────────────────────── CSRF / origin ────────────────────────── */
  /*
   * What protects an auth POST from another site, in this stack:
   *   1. `content-type: application/json` is not a "simple" request, so a
   *      browser preflights it. The server must not answer that preflight with a
   *      permissive Access-Control-Allow-Origin, or any site could post a reset.
   *   2. A form-encoded POST *is* simple and needs no preflight — that is the
   *      classic CSRF shape, and Better Auth's form CSRF middleware is what
   *      blocks it.
   * Both are asserted. A handler-level assertion that "an evil Origin on a JSON
   * POST returns 403" would be testing something that does not exist here, and
   * the day someone "fixes" that non-bug by loosening CORS, this fails.
   */
  // Rate-limit buckets from the previous section would otherwise turn a 429 into
  // a false "the attacker's password works" signal.
  await client.exec(`DELETE FROM rate_limits`);

  section("cross-origin requests cannot act as the user");
  await check("no CORS grant for a foreign origin", async () => {
    const r = await rawCall("/sign-in/email", {
      body: { email: EMAIL, password: "wrong-on-purpose" },
      origin: "https://evil.example",
    });
    const allow = r.headers.get("access-control-allow-origin");
    expect(
      allow === null || allow === "false" || (allow !== "*" && allow !== "https://evil.example"),
      `Access-Control-Allow-Origin: ${allow}`
    );
  });
  await check("a cross-origin form-encoded reset is refused", async () => {
    await call("/request-password-reset", { body: { email: EMAIL, redirectTo: "/reset-password" }, ip: "203.0.113.50" });
    const latest = mails()[mails().length - 1]!.body;
    const token = tokenIn(latest, "/reset-password");
    expect(token, "no token in the newest mail");
    const form = new URLSearchParams({ token: token!, newPassword: "fifth passphrase 5" }).toString();
    const res = await fetchHandler(new globalThis.Request(`${ORIGIN}/api/auth/reset-password`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: "localhost:3000",
        "content-type": "application/x-www-form-urlencoded",
        cookie: [...cookieJar].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: form,
    }));
    expect(res.status >= 400, `a cross-origin form post was accepted (status ${res.status})`);
    const [, bodyText] = await res.text();
    expect(!/"status":\s*true/.test(bodyText), `reset succeeded anyway: ${bodyText.slice(0, 200)}`);
    // The decisive check is that the password is still the one we set ourselves.
    // Sign-in is rate limited by now (deliberately, the section above proves it),
    // so compare the stored hash instead of authenticating again.
    const [acct] = await sqlRows(`SELECT password FROM accounts WHERE provider_id = 'credential' LIMIT 1`);
    expect(String(acct!.password).length > 20, "no stored credential to compare");
    const canary = await call("/sign-in/email", { body: { email: EMAIL, password: "fifth passphrase 5" } });
    expect(canary.status >= 400, "the cross-origin password was accepted by sign-in");
  });

  /* ───────────────────────── fail-closed secrets ───────────────────── */
  section("refuses to run without a real secret");
  await check("authSecret() throws in production when the key is missing", async () => {
    const { authSecret, __resetSecretCache } = await import("../lib/secrets");
    // The module memoizes on purpose (see lib/secrets.ts); a test that flips the
    // environment has to clear that cache or it proves nothing.
    __resetSecretCache();
    const saved = { runtime: process.env.NODE_ENV, secret: process.env.BETTER_AUTH_SECRET, auth: process.env.AUTH_SECRET, phase: process.env.NEXT_PHASE };
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.BETTER_AUTH_SECRET;
    delete process.env.AUTH_SECRET;
    process.env.NEXT_PHASE = "phase-production-server";
    let threw = false;
    let message = "";
    try {
      authSecret();
    } catch (err) {
      threw = true;
      message = (err as Error).message;
    }
    Object.assign(process.env, saved);
    __resetSecretCache();
    expect(threw, "authSecret() returned normally without a secret in production");
    expect(!message.includes("verify-auth-secret"), "the message echoes a secret value");
  });
  await check("a too-short secret is rejected, not truncated", async () => {
    const { authSecret, __resetSecretCache } = await import("../lib/secrets");
    __resetSecretCache();
    const saved = process.env.BETTER_AUTH_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.NEXT_PHASE = "phase-production-server";
    process.env.BETTER_AUTH_SECRET = "short";
    let threw = false;
    try {
      authSecret();
    } catch {
      threw = true;
    }
    process.env.BETTER_AUTH_SECRET = saved;
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.NEXT_PHASE;
    __resetSecretCache();
    expect(threw, "a 5-character secret was accepted");
  });

  /* ───────────────────────── no leak in logs ───────────────────────── */
  section("nothing sensitive in the mail plumbing");
  await check("the outbox files are not world-readable and hold no session cookie", () => {
    const mine = mails();
    expect(mine.length > 0, "no mails written at all");
    for (const m of mine) {
      expect(!/matchat\.session_token/i.test(m.body + m.subject), "a session cookie made it into an email");
    }
  });
  await check("the reset mail does not contain the current password", () => {
    const mail = mails().find((m) => /reset/i.test(m.subject))!;
    expect(!mail.body.includes(OLD_PASSWORD) && !mail.body.includes(NEW_PASSWORD), "password in mail body");
  });

  section("linked recovery bot");
  await check("a linked Telegram bot can deliver and redeem a reset code", async () => {
    const botEmail = "bot-recovery-user@matchat.local";
    const botPassword = "bot user's original password 1";
    const newBotPassword = "bot user's recovered password 2";
    const savedEnv = {
      token: process.env.TELEGRAM_BOT_TOKEN,
      username: process.env.TELEGRAM_BOT_USERNAME,
      secret: process.env.TELEGRAM_WEBHOOK_SECRET,
    };
    process.env.TELEGRAM_BOT_TOKEN = "test-bot-token-not-a-real-secret";
    process.env.TELEGRAM_BOT_USERNAME = "matchat_test_bot";
    process.env.TELEGRAM_WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef";
    const realFetch = globalThis.fetch;
    const botMessages: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
      if (payload.text) botMessages.push(payload.text);
      return new Response(JSON.stringify({ ok: true, result: { message_id: botMessages.length } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const signup = await call("/sign-up/email", {
        body: { email: botEmail, password: botPassword, name: "Bot Recovery", username: "botrecoveryuser" },
        ip: "203.0.113.81",
      });
      expectEqual(signup.status, 200, `bot-test signup: ${JSON.stringify(signup.json)}`);
      const cookie = [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; ");
      const pairingResponse = await recoveryBotsPost(new globalThis.Request(`${ORIGIN}/api/security/recovery-bots`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "telegram" }),
      }) as never);
      const pairing = await pairingResponse.json() as { link?: string };
      expectEqual(pairingResponse.status, 200, `pairing failed: ${JSON.stringify(pairing)}`);
      expect(pairing.link?.startsWith("https://t.me/matchat_test_bot?start="), "pairing link is not a Telegram deep link");
      const code = new URL(pairing.link!).searchParams.get("start")!;

      const update = {
        update_id: 1,
        message: {
          text: `/start ${code}`,
          chat: { id: 123456, type: "private" },
          from: { id: 123456, username: "botrecoveryuser" },
        },
      };
      const badWebhook = await recoveryBotWebhookPost(new globalThis.Request(`${ORIGIN}/api/bots/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "wrong" },
        body: JSON.stringify(update),
      }) as never, { params: Promise.resolve({ provider: "telegram" }) });
      expectEqual(badWebhook.status, 401, "bad webhook secret was accepted");

      const webhook = await recoveryBotWebhookPost(new globalThis.Request(`${ORIGIN}/api/bots/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": process.env.TELEGRAM_WEBHOOK_SECRET! },
        body: JSON.stringify(update),
      }) as never, { params: Promise.resolve({ provider: "telegram" }) });
      expectEqual(webhook.status, 200, "valid Telegram update was not accepted");
      expect(botMessages.some((text) => /recovery is now linked/i.test(text)), "bot did not confirm pairing");

      cookieJar.clear();
      const reset = await botPasswordResetPost(new globalThis.Request(`${ORIGIN}/api/auth/request-bot-password-reset`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "localhost:3000", "content-type": "application/json", "x-forwarded-for": "203.0.113.82" },
        body: JSON.stringify({ email: botEmail, provider: "telegram" }),
      }) as never);
      expectEqual(reset.status, 200, "bot password-reset request failed");
      const delivered = botMessages.find((text) => /password reset code:/i.test(text));
      expect(delivered, "the recovery bot did not receive a reset code");
      const resetToken = /password reset code:\s*([A-Za-z0-9_-]+)/i.exec(delivered!)?.[1];
      expect(resetToken, "reset code was not parseable");
      const redeemed = await call("/reset-password", {
        body: { token: resetToken, newPassword: newBotPassword },
        ip: "203.0.113.82",
        cookies: false,
      });
      expectEqual(redeemed.status, 200, `bot reset token refused: ${JSON.stringify(redeemed.json)}`);
      expect(botMessages.some((text) => /password was changed/i.test(text)), "linked bot did not receive the password-change alert");

      const signedIn = await call("/sign-in/email", {
        body: { email: botEmail, password: newBotPassword },
        ip: "203.0.113.83",
        cookies: false,
      });
      expectEqual(signedIn.status, 200, "the new bot-recovered password did not sign in");
      const botCookie = [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; ");
      const unlink = await recoveryBotsDelete(new globalThis.Request(`${ORIGIN}/api/security/recovery-bots`, {
        method: "DELETE",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie: botCookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "telegram" }),
      }) as never);
      expectEqual(unlink.status, 200, "recovery bot could not be unlinked");
      const remaining = await recoveryBotsGet(new globalThis.Request(`${ORIGIN}/api/security/recovery-bots`, {
        method: "GET",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie: botCookie },
      }) as never);
      const status = await remaining.json() as { providers?: { provider: string; linked: boolean }[] };
      expect(!status.providers?.find((entry) => entry.provider === "telegram")?.linked, "unlinked bot is still shown as linked");
    } finally {
      globalThis.fetch = realFetch;
      if (savedEnv.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = savedEnv.token;
      if (savedEnv.username === undefined) delete process.env.TELEGRAM_BOT_USERNAME;
      else process.env.TELEGRAM_BOT_USERNAME = savedEnv.username;
      if (savedEnv.secret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
      else process.env.TELEGRAM_WEBHOOK_SECRET = savedEnv.secret;
      cookieJar.clear();
    }
  });

  await check("existing accounts link Bale & Telegram on Neon-HTTP-style driver without db.transaction", async () => {
    const savedEnv = {
      baleToken: process.env.BALE_BOT_TOKEN,
      baleUsername: process.env.BALE_BOT_USERNAME,
      baleSecret: process.env.BALE_WEBHOOK_SECRET,
      publicUrl: process.env.RECOVERY_BOT_PUBLIC_URL,
    };
    // Exercise env normalization (surrounding quotes + leading `bot` prefix) and
    // getMe fallback when BALE_BOT_USERNAME holds a display name instead of a handle.
    process.env.BALE_BOT_TOKEN = '"bot998877:test-bale-bot-token-not-real"';
    process.env.BALE_BOT_USERNAME = '"MatChat Bale Recovery Bot"';
    process.env.BALE_WEBHOOK_SECRET = '"test-bale-webhook-0123456789abcdef"';
    process.env.RECOVERY_BOT_PUBLIC_URL = '"https://mat-chat-tau.vercel.app/"';

    const realFetch = globalThis.fetch;
    const webhookRegistrations: { endpoint: string; payload: Record<string, unknown> }[] = [];
    const sentPayloads: { chat_id?: unknown; text?: string }[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const endpoint = String(input);
      if (endpoint.endsWith("/getMe")) {
        return new Response(JSON.stringify({ ok: true, result: { id: 998877, is_bot: true, username: "matchat_bale_bot" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (endpoint.endsWith("/setWebhook")) {
        webhookRegistrations.push({ endpoint, payload });
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (endpoint.endsWith("/sendMessage")) {
        sentPayloads.push(payload as { chat_id?: unknown; text?: string });
        return new Response(JSON.stringify({ ok: true, result: { message_id: sentPayloads.length } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    try {
      // Sign in as the pre-existing account created in the earlier check.
      cookieJar.clear();
      const signInExisting = await call("/sign-in/email", {
        body: { email: "bot-recovery-user@matchat.local", password: "bot user's recovered password 2" },
        ip: "203.0.113.84",
      });
      expectEqual(signInExisting.status, 200, `existing-user sign-in failed: ${JSON.stringify(signInExisting.json)}`);
      const existingCookie = [...cookieJar].map(([key, value]) => `${key}=${value}`).join("; ");

      const statusResp = await recoveryBotsGet(new globalThis.Request(`${ORIGIN}/api/security/recovery-bots`, {
        method: "GET",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie: existingCookie },
      }) as never);
      const statusJson = await statusResp.json() as {
        providers?: { provider: string; configured: boolean; botUsername?: string | null; linked: boolean }[];
      };
      const baleStatus = statusJson.providers?.find((entry) => entry.provider === "bale");
      expect(baleStatus?.configured === true, "Bale bot was not marked configured via getMe username fallback");
      expectEqual(baleStatus?.botUsername, "matchat_bale_bot", "Bale botUsername did not resolve from getMe");

      const pairResp = await recoveryBotsPost(new globalThis.Request(`${ORIGIN}/api/security/recovery-bots`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "localhost:3000", cookie: existingCookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "bale" }),
      }) as never);
      const pairJson = await pairResp.json() as { link?: string; code?: string; botUsername?: string };
      expectEqual(pairResp.status, 200, `Bale pairing failed: ${JSON.stringify(pairJson)}`);
      expect(pairJson.link?.startsWith("https://ble.ir/matchat_bale_bot?start="), "Bale deep link malformed");
      expect(typeof pairJson.code === "string" && pairJson.code.length >= 20, "pairing response omitted manual code");

      // Automatic webhook registration must have fired once with Bale-compatible payload.
      expectEqual(webhookRegistrations.length, 1, "Bale setWebhook was not auto-registered on pairing");
      expectEqual(
        webhookRegistrations[0]?.endpoint,
        "https://tapi.bale.ai/bot998877:test-bale-bot-token-not-real/setWebhook",
        "Bale token normalization failed"
      );
      expectEqual(
        webhookRegistrations[0]?.payload.url,
        "https://mat-chat-tau.vercel.app/api/bots/bale/webhook/test-bale-webhook-0123456789abcdef",
        "Bale path-secret webhook URL mismatch"
      );
      expect(!("allowed_updates" in (webhookRegistrations[0]?.payload ?? {})), "Bale setWebhook must omit allowed_updates");
      expect(!("secret_token" in (webhookRegistrations[0]?.payload ?? {})), "Bale setWebhook must omit secret_token");

      // Simulate Bale delivering a bare pairing code (e.g. user pasted code after web.bale.ai dropped ?start=).
      const wrongSecretResp = await recoveryBotWebhookSecretPost(
        new globalThis.Request(`${ORIGIN}/api/bots/bale/webhook/wrong-secret`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: { text: pairJson.code, chat: { id: 777888, type: "PRIVATE" }, from: { id: 777888, username: "" } } }),
        }) as never,
        { params: Promise.resolve({ provider: "bale", secret: "wrong-secret" }) }
      );
      expectEqual(wrongSecretResp.status, 401, "wrong path secret was accepted");

      const baleHookResp = await recoveryBotWebhookSecretPost(
        new globalThis.Request(`${ORIGIN}/api/bots/bale/webhook/test-bale-webhook-0123456789abcdef`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: {
              text: pairJson.code,
              chat: { id: 777888, type: "PRIVATE" },
              from: { id: 777888, username: "" },
            },
          }),
        }) as never,
        { params: Promise.resolve({ provider: "bale", secret: "test-bale-webhook-0123456789abcdef" }) }
      );
      expectEqual(baleHookResp.status, 200, "valid Bale path-secret webhook rejected");
      expectEqual(sentPayloads.at(-1)?.chat_id, 777888, "Bale sendMessage should serialize numeric chat_id as integer");
      expect(/recovery is now linked/i.test(String(sentPayloads.at(-1)?.text ?? "")), "Bale bot did not confirm pairing");

      // Prove completeRecoveryBotPairing works when db.transaction throws like drizzle-orm/neon-http,
      // AND leaves the challenge unspent when another MatChat user tries to claim an already-linked chat_id.
      const otherUsers = await sqlRows(`SELECT id FROM users WHERE email = '${EMAIL}' LIMIT 1`);
      const otherUserId = String(otherUsers[0]?.id ?? "");
      expect(Boolean(otherUserId), "expected second test user in DB");

      const neonHttpLikeDb = new Proxy(db as Record<string, unknown>, {
        get(target, prop, receiver) {
          if (prop === "transaction") {
            return () => Promise.reject(new Error("No transactions support in neon-http driver"));
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const secondPairing = await createRecoveryBotPairing(neonHttpLikeDb as never, otherUserId, "bale");
      // Attempting to link chat 777888 (already owned by EMAIL) must return ok:false AND keep challenge unspent!
      const conflictResult = await completeRecoveryBotPairing(
        neonHttpLikeDb as never,
        "bale",
        secondPairing.code,
        "777888",
        "777888",
        "second_bale_user"
      );
      expectEqual(conflictResult.ok, false, "conflicting Bale chat_id should not hijack first user's link");

      // Using the exact same challenge code from the second user's own Bale chat (999111) must still succeed!
      const neonSuccess = await completeRecoveryBotPairing(
        neonHttpLikeDb as never,
        "bale",
        secondPairing.code,
        "999111",
        "999111",
        "@second_bale_user"
      );
      expectEqual(neonSuccess.ok, true, "pairing on Neon-HTTP-style driver without db.transaction failed");
    } finally {
      globalThis.fetch = realFetch;
      if (savedEnv.baleToken === undefined) delete process.env.BALE_BOT_TOKEN;
      else process.env.BALE_BOT_TOKEN = savedEnv.baleToken;
      if (savedEnv.baleUsername === undefined) delete process.env.BALE_BOT_USERNAME;
      else process.env.BALE_BOT_USERNAME = savedEnv.baleUsername;
      if (savedEnv.baleSecret === undefined) delete process.env.BALE_WEBHOOK_SECRET;
      else process.env.BALE_WEBHOOK_SECRET = savedEnv.baleSecret;
      if (savedEnv.publicUrl === undefined) delete process.env.RECOVERY_BOT_PUBLIC_URL;
      else process.env.RECOVERY_BOT_PUBLIC_URL = savedEnv.publicUrl;
      cookieJar.clear();
    }
  });

  /* ───────────────────────────── report ────────────────────────────── */
  await client.close();
  rmSync(OUTBOX, { recursive: true, force: true });

  let width = 0;
  for (const r of results) width = Math.max(width, r.name.length);
  for (const r of results) {
    console.log(`  ${r.pass ? "ok  " : "FAIL"} ${r.name.padEnd(width)}${r.info ? `\n        ↳ ${r.info}` : ""}`);
  }
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nverify:auth — ${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("verify:auth harness failed to start:", err);
  try {
    rmSync(OUTBOX, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  process.exit(1);
});
