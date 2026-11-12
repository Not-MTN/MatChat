/**
 * End-to-end checks for changing the login email — and for every way the
 * mailed link can fail when it is opened.
 *
 *   npm run verify:email-change
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * Like scripts/verify-auth.ts, there is no mocked auth server and no stubbed
 * mailer in here. It boots the app's real `auth` object (lib/auth.ts) behind
 * the app's real route handlers — POST /api/me/email for the request,
 * POST/GET /api/me/email-verification for the resend affordance, and
 * app/api/auth/[...all] for sign-up/sign-in and the link redemption — runs
 * them against PGlite with the app's own migrations, and reads tokens out of
 * the same .eml files a developer reads locally.
 *
 * Every assertion checks behaviour the deployed code can actually exhibit:
 *
 *   • the wrapper refuses anonymous callers, wrong passwords, the current
 *     address, malformed and taken addresses;
 *   • Better Auth's own /change-email endpoint stays shut over HTTP;
 *   • the new inbox gets the change link while the old inbox gets a tripwire
 *     notice naming the destination;
 *   • the login does not move until the link is opened — and when it does,
 *     the OLD inbox also gets the completion notice (the takeover signal
 *     that outlives the tripwire's advice);
 *   • afterwards the new address signs in and the old one stops working;
 *   • a spent link is REFUSED — with INVALID_TOKEN since Better Auth 1.7
 *     (USER_NOT_FOUND before it), a code the landing page turns into
 *     "already used, or a newer one replaced it", and specifically NOT the
 *     success-shaped copy the generic mapper once produced from the words
 *     "not found";
 *   • the race is answered, not crashed: when a third account registers the
 *     destination while the link sits in an inbox, redemption is refused with
 *     CHANGE_TARGET_TAKEN (409, real body, deterministic on re-click) instead
 *     of Better Auth's empty-body 500 against the unique index — and both
 *     logins stay exactly as they were;
 *   • a change link opened in a browser signed in as SOMEONE ELSE answers
 *     INVALID_USER (the code whose copy says "sign out or use a private
 *     window") and changes nothing;
 *   • the resend wrapper reports honest state, mails the session's own
 *     address a PLAIN verification link (never a change token), answers
 *     `alreadyVerified` once confirmed, refuses anonymous callers, and caps
 *     at the configured 4-per-10-minutes with a Retry-After;
 *   • the client-facing copy table (lib/verify-email-copy.ts) covers every
 *     code the server can answer with — asserted here so a renamed constant
 *     on either side fails a check instead of degrading to "Invalid user".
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

// The race: R1 asks to move to RT; a third account claims RT before the link
// is opened.
const RACE_R1 = "race-r1@matchat.local";
const RACE_TARGET = "race-target@matchat.local";
// The cross-account refusal: U1's link, opened while signed in as U2.
const CROSS_U1 = "cross-u1@matchat.local";
const CROSS_U1_NEW = "cross-u1-new@matchat.local";
const CROSS_U2 = "cross-u2@matchat.local";
// The resend wrapper.
const RESEND_UNVERIFIED = "resend-unverified@matchat.local";
const RESEND_LIMITED = "resend-limited@matchat.local";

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
    for (const raw of sql.split(">- statement-breakpoint")) {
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
  const { GET: meVerifyGet, POST: meVerifyPost } = await import(
    "../app/api/me/email-verification/route"
  );
  const { readChangeEmailToken } = await import("../lib/email-change-token");
  const { failureRetryable } = await import("../lib/email");
  const { describeVerifyEmailError, VERIFY_EMAIL_ERROR_CODES } = await import(
    "../lib/verify-email-copy"
  );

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

  async function meVerifyCall(method: "GET" | "POST") {
    const req = new globalThis.Request(`${ORIGIN}/api/me/email-verification`, {
      method,
      headers: { origin: ORIGIN, host: "localhost:3000", "x-forwarded-for": "203.0.113.77", cookie: cookieHeader() },
    });
    const res = ((await (method === "GET" ? meVerifyGet : meVerifyPost)(req as never)) as Response);
    storeCookies(res);
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return {
      status: res.status,
      json: json as Record<string, unknown> | null,
      retryAfter: res.headers.get("retry-after"),
    };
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
  /** The change link (subject-matched) mailed to `to` since mail #`since`. */
  function changeMailSince(to: string, since: number) {
    return mails()
      .slice(since)
      .find((m) => m.to === to && /new.*login email/i.test(m.subject));
  }
  /** Sign up and confirm the address, leaving the jar holding its session. */
  async function signUpVerified(email: string, username: string, name: string) {
    const before = mails().length;
    const up = await authCall("/sign-up/email", { body: { email, password: PASSWORD, name, username } });
    const t = tokenIn(mails().slice(before).find((m) => m.to === email)?.body ?? "");
    if (t) await authCall(`/verify-email?token=${encodeURIComponent(t)}`, { method: "GET" });
    return up;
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
  // decode payload to confirm it names the destination (via the SHARED reader
  // the server and the landing page also use)
  const payload = readChangeEmailToken(changeToken!);
  check(payload?.updateTo === NEW_EMAIL && payload?.email === OLD_EMAIL, "token carries both addresses (shared reader)");
  const beforeRedeem = mails().length;
  const redeem = await authCall(`/verify-email?token=${encodeURIComponent(changeToken!)}`, { method: "GET" });
  check(redeem.status === 200, "redeeming the link succeeds", JSON.stringify(redeem.json)?.slice(0, 160));
  check((await userRow(NEW_EMAIL))?.email_verified === true, "login moved and is verified");
  check((await userRow(OLD_EMAIL)) === undefined, "old address no longer resolves");

  // ── the old inbox learns the move COMPLETED, not just that it was asked ──
  const completion = mails()
    .slice(beforeRedeem)
    .find((m) => m.to === OLD_EMAIL && /login email was changed/i.test(m.subject));
  check(!!completion, "old inbox got the completion notice", completion?.subject ?? "(none)");
  check(
    !!completion && completion.body.includes(NEW_EMAIL),
    "completion notice names the address resets now go to"
  );

  // ── a spent link says so, in the code the landing page can translate ──
  const spent = await authCall(`/verify-email?token=${encodeURIComponent(changeToken!)}`, { method: "GET" });
  // Better Auth 1.7 binds a change link to the account id and refuses it with
  // INVALID_TOKEN once the address it was issued for is no longer that
  // account's login (1.6 looked the account up BY that address and answered
  // USER_NOT_FOUND). Either way the two things that matter are the same: it
  // is a refusal, and it is not mistaken for the race.
  check(
    spent.status === 401 && (spent.json as { code?: string } | null)?.code === "INVALID_TOKEN",
    "a spent change link is refused with INVALID_TOKEN (not a false success, not the race 409)",
    `status=${spent.status} body=${JSON.stringify(spent.json)?.slice(0, 120)}`
  );

  // ── sign in with the new login ──
  jar.clear();
  const signinNew = await authCall("/sign-in/email", { body: { email: NEW_EMAIL, password: PASSWORD } });
  check(signinNew.status === 200, "sign-in with the new email works");
  const signinOld = await authCall("/sign-in/email", { body: { email: OLD_EMAIL, password: PASSWORD } });
  check(signinOld.status !== 200, "sign-in with the old email stops working", `status=${signinOld.status}`);

  // ── the race: destination claimed while the link is in flight ──
  jar.clear();
  await signUpVerified(RACE_R1, "racer1", "Race One");
  const beforeRace = mails().length;
  const raceReq = await meEmailCall({ newEmail: RACE_TARGET, currentPassword: PASSWORD });
  check(raceReq.status === 200, "race: change request accepted while the target is free");
  const raceMail = changeMailSince(RACE_TARGET, beforeRace);
  const raceToken = tokenIn(raceMail?.body ?? "");
  check(!!raceToken, "race: change link extracted");

  // the claim — a DIFFERENT account registers the destination address
  jar.clear();
  const claim = await authCall("/sign-up/email", {
    body: { email: RACE_TARGET, password: PASSWORD, name: "Claimer", username: "raceclaim" },
  });
  check(claim.status === 200, "race: a third account can still register the pending destination");

  // redemption, as the inbox owner would: fresh browser, no session
  jar.clear();
  const raceRedeem = await authCall(`/verify-email?token=${encodeURIComponent(raceToken!)}`, { method: "GET" });
  check(
    raceRedeem.status === 409 && (raceRedeem.json as { code?: string } | null)?.code === "CHANGE_TARGET_TAKEN",
    "race: redemption is refused with CHANGE_TARGET_TAKEN — not an empty-body 500",
    `status=${raceRedeem.status} body=${JSON.stringify(raceRedeem.json)?.slice(0, 140)}`
  );
  check(
    typeof (raceRedeem.json as { message?: unknown } | null)?.message === "string" &&
      String((raceRedeem.json as { message?: string }).message).length > 20,
    "race: the refusal carries a real, actionable message"
  );
  check((await userRow(RACE_R1))?.email === RACE_R1, "race: the requester's login did not move");
  check((await userRow(RACE_TARGET))?.username === "raceclaim", "race: the destination stays with its new owner");

  // deterministic, not a one-off: the same click again answers the same way
  const raceAgain = await authCall(`/verify-email?token=${encodeURIComponent(raceToken!)}`, { method: "GET" });
  check(
    raceAgain.status === 409 && (raceAgain.json as { code?: string } | null)?.code === "CHANGE_TARGET_TAKEN",
    "race: re-clicking the poisoned link answers identically (never a transient 500)"
  );

  // ── cross-account: a change link opened in someone else's browser ──
  jar.clear();
  await signUpVerified(CROSS_U1, "crossu1", "Cross One");
  const beforeCross = mails().length;
  const crossReq = await meEmailCall({ newEmail: CROSS_U1_NEW, currentPassword: PASSWORD });
  check(crossReq.status === 200, "cross: change request accepted");
  const crossToken = tokenIn(changeMailSince(CROSS_U1_NEW, beforeCross)?.body ?? "");
  check(!!crossToken, "cross: change link extracted");
  // sign in as a DIFFERENT account, then open U1's link
  jar.clear();
  await authCall("/sign-up/email", {
    body: { email: CROSS_U2, password: PASSWORD, name: "Cross Two", username: "crossu2" },
  });
  const crossRedeem = await authCall(`/verify-email?token=${encodeURIComponent(crossToken!)}`, { method: "GET" });
  check(
    crossRedeem.status === 401 && (crossRedeem.json as { code?: string } | null)?.code === "INVALID_USER",
    "cross: a signed-in stranger gets INVALID_USER (the code whose copy says 'sign out or private window')",
    `status=${crossRedeem.status} body=${JSON.stringify(crossRedeem.json)?.slice(0, 120)}`
  );
  check((await userRow(CROSS_U1))?.email === CROSS_U1, "cross: the victim's login did not move");
  check((await userRow(CROSS_U1_NEW)) === undefined, "cross: the stranger did not adopt the destination either");

  // ── the resend wrapper: /api/me/email-verification ──
  jar.clear();
  const anonVerify = await meVerifyCall("POST");
  check(anonVerify.status === 401, "resend: anonymous POST is refused", `status=${anonVerify.status}`);

  // unverified account: honest state, a PLAIN verification mail, then honest "already verified"
  jar.clear();
  await authCall("/sign-up/email", {
    body: { email: RESEND_UNVERIFIED, password: PASSWORD, name: "Resend Me", username: "resenduv" },
  });
  const stateGet = await meVerifyCall("GET");
  check(
    stateGet.status === 200 &&
      stateGet.json?.email === RESEND_UNVERIFIED &&
      stateGet.json?.verified === false &&
      stateGet.json?.canResend === true,
    "resend: GET reports the unverified state honestly",
    JSON.stringify(stateGet.json)?.slice(0, 140)
  );
  const beforeResend = mails().length;
  const resend1 = await meVerifyCall("POST");
  check(resend1.status === 200 && resend1.json?.ok === true, "resend: POST succeeds for the unverified account");
  const resendMail = mails().slice(beforeResend).find((m) => m.to === RESEND_UNVERIFIED);
  check(!!resendMail && /confirm your email/i.test(resendMail.subject), "resend: mail uses the plain verification template", resendMail?.subject ?? "(none)");
  const resendToken = tokenIn(resendMail?.body ?? "");
  check(!!resendToken && readChangeEmailToken(resendToken!) === null, "resend: the mailed token is NOT a change token (no updateTo)");
  const resendRedeem = await authCall(`/verify-email?token=${encodeURIComponent(resendToken!)}`, { method: "GET" });
  check(resendRedeem.status === 200 && (await userRow(RESEND_UNVERIFIED))?.email_verified === true, "resend: the resent link verifies the account");
  const resend2 = await meVerifyCall("POST");
  check(
    resend2.status === 200 && resend2.json?.alreadyVerified === true,
    "resend: a verified account is told it has nothing to do",
    JSON.stringify(resend2.json)?.slice(0, 120)
  );

  // the cap: 4 per 10 minutes per address, refused at the 5th with Retry-After
  jar.clear();
  await authCall("/sign-up/email", {
    body: { email: RESEND_LIMITED, password: PASSWORD, name: "Limited", username: "resendrl" },
  });
  let lastStatus = 0;
  let refusedAt = 0;
  let retryAfter: string | null = null;
  for (let i = 1; i <= 5; i++) {
    const r = await meVerifyCall("POST");
    lastStatus = r.status;
    if (r.status === 429) {
      refusedAt = i;
      retryAfter = r.retryAfter;
      break;
    }
  }
  check(refusedAt === 5 && lastStatus === 429, "resend: the 5th request in the window is refused with 429", `refusedAt=${refusedAt}`);
  check(!!retryAfter && Number(retryAfter) > 0, "resend: the refusal carries Retry-After", `retryAfter=${retryAfter}`);

  // ── the copy table the landing page renders ──
  for (const code of VERIFY_EMAIL_ERROR_CODES) {
    // No server message: the table's own fallback must stand alone.
    const fallback = describeVerifyEmailError({ code });
    check(!!fallback && fallback.length > 20, `copy: ${code} has an actionable fallback sentence`);
    // With one: codes that carry a server-composed message prefer it (the
    // server knows the address and the moment; the table does not).
    const withMessage = describeVerifyEmailError({ code, message: "a sufficiently long server-composed message" });
    const prefersServer = code === "CHANGE_TARGET_TAKEN" || code === "VERIFY_FAILED";
    check(
      prefersServer
        ? withMessage === "a sufficiently long server-composed message"
        : !!withMessage && withMessage.length > 20,
      `copy: ${code} ${prefersServer ? "prefers the server's own message" : "keeps its fixed sentence"}`
    );
  }
  check(describeVerifyEmailError({ code: "SOMETHING_ELSE" }) === null, "copy: unknown codes fall through to the generic mapper");
  const notFoundCopy = describeVerifyEmailError({ code: "USER_NOT_FOUND", message: "User not found" }) ?? "";
  check(
    !/if that address has an account/i.test(notFoundCopy),
    "copy: USER_NOT_FOUND never renders the forgot-password success line (the false-success regression)"
  );
  // The spent-link refusal arrives as INVALID_TOKEN (see above), so that
  // sentence has to cover "already used" — otherwise a person whose change
  // went through is told their link was damaged.
  check(
    /already been used/i.test(describeVerifyEmailError({ code: "INVALID_TOKEN" }) ?? ""),
    "copy: INVALID_TOKEN says the link may already have been used (what a spent change link now answers)"
  );
  check(
    /signed in as a different account/i.test(describeVerifyEmailError({ code: "INVALID_USER" }) ?? ""),
    "copy: INVALID_USER names the actual cause (another session in this browser)"
  );
  const takenCopy = describeVerifyEmailError({ code: "CHANGE_TARGET_TAKEN", message: "custom server wording" }) ?? "";
  check(takenCopy === "custom server wording", "copy: CHANGE_TARGET_TAKEN prefers the server's own message");
  // every code the server actually answered above must be one the table owns
  for (const [label, code] of [
    ["spent link", (spent.json as { code?: string } | null)?.code],
    ["race", (raceRedeem.json as { code?: string } | null)?.code],
    ["cross-account", (crossRedeem.json as { code?: string } | null)?.code],
  ] as const) {
    check(
      !!code && (VERIFY_EMAIL_ERROR_CODES as readonly string[]).includes(code),
      `copy: the ${label} refusal's code (${code ?? "none"}) is in the client table`
    );
  }

  // ── delivery-failure classification: retry or call an operator ──
  // The email-change wrapper's answer depends on this: retryable failures say
  // "try again", non-retryable ones say "this is a server configuration
  // problem — retrying will not help". A Gmail deployment (this app's
  // documented low-volume bridge) lives or dies by 535 landing on the right
  // side, so the real strings are pinned here.
  const nonRetryable = [
    ["gmail 535 invalid login", '535-5.7.8 Username and Password not accepted. Learn more at\n535 5.7.8  https://support.google.com/mail/?p=BadCredentials. abc123sm456 - gsmtp'],
    ["gmail app-password required", "534-5.7.9 Application-specific password required. Learn more at"],
    ["gmail web-login demand", "534-5.7.14 <IP> Please log in via your web browser"],
    ["resend revoked key (403)", "resend responded 403: {\"statusCode\":403,\"message\":\"Forbidden\"}"],
    ["postmark unverified sender (422)", "postmark responded 422: {\"ErrorCode\":406,\"Message\":\"Sender signature is not confirmed\"}"],
  ] as const;
  for (const [label, reason] of nonRetryable) {
    check(failureRetryable(reason) === false, `classify: ${label} is NOT retryable (operator must act)`);
  }
  const retryable = [
    ["smtp socket killed mid-TLS", "Client network socket disconnected before secure TLS connection was established"],
    ["gmail daily sending cap", "421-4.7.0 Daily user sending limit exceeded. gsmtp"],
    ["provider outage (5xx)", "resend responded 500: internal error"],
    ["rate-limited by provider (429)", "resend responded 429: too many requests"],
    ["dns/network blip", "getaddrinfo ENOTFOUND api.resend.com"],
  ] as const;
  for (const [label, reason] of retryable) {
    check(failureRetryable(reason) === true, `classify: ${label} IS retryable (transient)`);
  }

  console.log(failures === 0 ? "\nemail-change flow: ALL CHECKS PASSED" : `\nemail-change flow: ${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
