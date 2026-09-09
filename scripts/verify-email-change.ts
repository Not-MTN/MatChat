/**
 * End-to-end checks for changing the login email.
 *
 *   npm run verify:email-change
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * Like scripts/verify-auth.ts, there is no mocked auth server and no stubbed
 * mailer in here. It boots the app's real `auth` object (lib/auth.ts) behind
 * the app's real route handlers — POST /api/me/email for the request,
 * app/api/auth/[...all] for sign-up/sign-in and the link redemption — runs
 * them against PGlite with the app's own migrations, and reads tokens out of
 * the same .eml files a developer reads locally.
 *
 * Every assertion checks behaviour the deployed code can actually exhibit:
 * that the wrapper refuses anonymous callers, wrong passwords, the current
 * address, malformed and taken addresses; that Better Auth's own
 * /change-email endpoint stays shut over HTTP; that the new inbox gets the
 * change link while the old inbox gets a tripwire notice naming the
 * destination; that the login does not move until the link is opened; and that
 * afterwards the new address signs in and the old one stops working.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

(process.env as Record<string, string | undefined>).NODE_ENV = "test";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "verify-email-change-secret-0123456789abcdef";
process.env.EMAIL_PROVIDER = "outbox";
process.env.EMAIL_DEV_OUTBOX = "1";
process.env.EMAIL_FROM = "MatChat <verify@matchat.local>";
const OUTBOX = mkdtempSync(join(tmpdir(), "matchat-mail-change-"));
process.env.EMAIL_OUTBOX_DIR = OUTBOX;

const ORIGIN = "http://localhost:3000";
const OLD_EMAIL = "change-old@matchat.local";
const NEW_EMAIL = "change-new@matchat.local";
const OTHER_EMAIL = "change-other@matchat.local";
const PASSWORD = "correct horse battery staple 9";

let failures = 0;
function check(ok: boolean, label: string, detail = "") {
  console.log(`  ${ok ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  const client = new PGlite();
  const dir = new URL("../db/migrations", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
    for (const raw of sql.split(">-- statement-breakpoint")) {
      const stmt = raw.trim();
      if (stmt) await client.exec(stmt);
    }
  }
  const schema = await import("../db/schema");
  const db = drizzle(client, { schema }) as never;
  (globalThis as Record<string, unknown>).__MATCHAT_DEMO_DB__ = db;

  await import("../lib/auth");
  const { GET: authGet, POST: authPost } = await import("../app/api/auth/[...all]/route");
  const { POST: emailPost } = await import("../app/api/me/email/route");

  const jar = new Map<string, string>();
  function storeCookies(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const idx = pair!.indexOf("=");
      const name = pair!.slice(0, idx).trim();
      const value = pair!.slice(idx + 1).trim();
      if (/;\s*max-age=0/i.test(c) || value === "") jar.delete(name);
      else jar.set(name, value);
    }
  }
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

  async function authCall(path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}) {
    const headers: Record<string, string> = { origin: ORIGIN, host: "localhost:3000", "x-forwarded-for": "203.0.113.77" };
    if (jar.size) headers.cookie = cookieHeader();
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    const method = init.method ?? (body ? "POST" : "GET");
    const req = new globalThis.Request(`${ORIGIN}/api/auth${path}`, { method, headers, body });
    const res = ((await (method === "GET" ? authGet : authPost)(req as never)) as Response);
    storeCookies(res);
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: res.status, json: json as Record<string, unknown> | null, text };
  }

  async function meEmailCall(body: unknown) {
    const req = new globalThis.Request(`${ORIGIN}/api/me/email`, {
      method: "POST",
      headers: {
        origin: ORIGIN, host: "localhost:3000", "x-forwarded-for": "203.0.113.77",
        "content-type": "application/json", cookie: cookieHeader(),
      },
      body: JSON.stringify(body),
    });
    const res = ((await emailPost(req as never)) as Response);
    storeCookies(res);
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: res.status, json: json as Record<string, unknown> | null };
  }

  async function userRow(email: string) {
    const res = await client.query(`SELECT * FROM users WHERE email = '${email}' LIMIT 1`);
    return (res as unknown as { rows: Record<string, unknown>[] }).rows[0];
  }

  function mails() {
    if (!existsSync(OUTBOX)) return [];
    return readdirSync(OUTBOX).filter((f) => f.endsWith(".eml")).map((f) => {
      const raw = readFileSync(join(OUTBOX, f), "utf8");
      return {
        to: /^To:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "",
        subject: /^Subject:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "",
        body: raw,
        file: f,
      };
    });
  }
  function tokenIn(body: string): string | null {
    const all = [...body.matchAll(/\/verify-email\?token=([A-Za-z0-9._~+%-]+)/g)];
    const last = all[all.length - 1];
    return last ? decodeURIComponent(last[1]!) : null;
  }

  // ── sign up + verify the old address ──
  const signup = await authCall("/sign-up/email", {
    body: { email: OLD_EMAIL, password: PASSWORD, name: "Change Me", username: "changeme" },
  });
  check(signup.status === 200, "sign-up works", JSON.stringify(signup.json)?.slice(0, 120));
  const verifyToken = tokenIn(mails().find((m) => m.to === OLD_EMAIL)?.body ?? "");
  check(!!verifyToken, "sign-up mailed a verification link");
  const verify = await authCall(`/verify-email?token=${encodeURIComponent(verifyToken!)}`, { method: "GET" });
  check(verify.status === 200 && (await userRow(OLD_EMAIL))?.email_verified === true, "old address verified");

  // second account to collide with
  jar.clear();
  await authCall("/sign-up/email", {
    body: { email: OTHER_EMAIL, password: PASSWORD, name: "Other", username: "changeother" },
  });
  jar.clear();
  const signin = await authCall("/sign-in/email", { body: { email: OLD_EMAIL, password: PASSWORD } });
  check(signin.status === 200, "sign-in as the old address works");

  // ── the wrapper refuses bad input ──
  const unauth = await (async () => {
    const saved = new Map(jar);
    jar.clear();
    const r = await meEmailCall({ newEmail: NEW_EMAIL, currentPassword: PASSWORD });
    for (const [k, v] of saved) jar.set(k, v);
    return r;
  })();
  check(unauth.status === 401, "unauthenticated request is refused", `status=${unauth.status}`);

  const wrongPw = await meEmailCall({ newEmail: NEW_EMAIL, currentPassword: "wrong password here" });
  check(wrongPw.status === 400, "wrong password is refused", JSON.stringify(wrongPw.json)?.slice(0, 140));

  const same = await meEmailCall({ newEmail: OLD_EMAIL, currentPassword: PASSWORD });
  check(same.status === 400, "same-as-current is refused", JSON.stringify(same.json)?.slice(0, 120));

  const badEmail = await meEmailCall({ newEmail: "not-an-email", currentPassword: PASSWORD });
  check(badEmail.status === 400, "malformed new email is refused", `status=${badEmail.status}`);

  const taken = await meEmailCall({ newEmail: OTHER_EMAIL, currentPassword: PASSWORD });
  check(taken.status === 409, "taken address is refused with 409", JSON.stringify(taken.json)?.slice(0, 120));

  // ── raw Better Auth endpoint stays shut ──
  const raw = await authCall("/change-email", { body: { newEmail: NEW_EMAIL } });
  check(raw.status === 403, "direct /api/auth/change-email is refused", `status=${raw.status} ${JSON.stringify(raw.json)?.slice(0, 100)}`);

  // ── happy path ──
  const before = mails().length;
  const req1 = await meEmailCall({ newEmail: NEW_EMAIL, currentPassword: PASSWORD });
  check(req1.status === 200, "change request accepted", JSON.stringify(req1.json)?.slice(0, 160));
  const fresh = mails().slice(before);
  const toNew = fresh.find((m) => m.to === NEW_EMAIL);
  const toOld = fresh.find((m) => m.to === OLD_EMAIL);
  check(!!toNew && /\/verify-email\?token=/.test(toNew.body), "new inbox got the confirmation link");
  check(!!toNew && /new.*login email/i.test(toNew.subject), "new-inbox mail uses the change template", toNew?.subject ?? "(none)");
  check(!!toOld && new RegExp(NEW_EMAIL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(toOld.body), "old inbox got the tripwire notice naming the new address");
  check((await userRow(OLD_EMAIL))?.email === OLD_EMAIL, "login is unchanged until the link is opened");

  // ── redeem ──
  const changeToken = tokenIn(toNew!.body);
  check(!!changeToken, "change token extracted");
  // decode payload to confirm it names the destination (mirrors the UI helper)
  const payload = JSON.parse(Buffer.from(changeToken!.split(".")[1]!, "base64url").toString("utf8")) as { updateTo?: string };
  check(payload.updateTo === NEW_EMAIL, "token carries the new address as updateTo");
  const redeem = await authCall(`/verify-email?token=${encodeURIComponent(changeToken!)}`, { method: "GET" });
  check(redeem.status === 200, "redeeming the link succeeds", JSON.stringify(redeem.json)?.slice(0, 160));
  check((await userRow(NEW_EMAIL))?.email_verified === true, "login moved and is verified");
  check((await userRow(OLD_EMAIL)) === undefined, "old address no longer resolves");

  // ── sign in with the new login ──
  jar.clear();
  const signinNew = await authCall("/sign-in/email", { body: { email: NEW_EMAIL, password: PASSWORD } });
  check(signinNew.status === 200, "sign-in with the new email works");
  const signinOld = await authCall("/sign-in/email", { body: { email: OLD_EMAIL, password: PASSWORD } });
  check(signinOld.status !== 200, "sign-in with the old email stops working", `status=${signinOld.status}`);

  console.log(failures === 0 ? "\nemail-change flow: ALL CHECKS PASSED" : `\nemail-change flow: ${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
