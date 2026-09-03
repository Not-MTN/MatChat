/**
 * End-to-end auth verification harness for MatChat.
 *
 * Runs Better Auth against PGlite (real Postgres compiled to WASM) using the
 * *exact* adapter configuration from lib/auth.ts and the real DDL generated
 * from db/schema.ts by drizzle-kit. This reproduces the Vercel/Neon auth path
 * faithfully without needing a live database.
 *
 * Covers the flows that all write to the `text`-PK Better Auth tables:
 *   1. signUpEmail   → users + accounts + sessions
 *   2. signInEmail   → sessions
 *   3. duplicate signup → must fail as a clean API error, not a 500
 *
 * Usage: npx tsx scripts/verify-signup.ts
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "../db/schema";

const MIGRATION = new URL("../db/migrations/0000_youthful_sabra.sql", import.meta.url);

const CREDS = {
  email: "matin@example.com",
  password: "SuperSecret123!",
  name: "Matin",
  username: "matin",
};

let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`  ${ok ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

async function buildDb() {
  const client = new PGlite();
  const sql = readFileSync(MIGRATION, "utf8");
  for (const raw of sql.split("--> statement-breakpoint")) {
    const stmt = raw.trim();
    if (stmt) await client.exec(stmt);
  }
  return { client, db: drizzle(client, { schema }) };
}

const count = async (client: PGlite, table: string) =>
  (await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0]?.n ?? -1;

/** Print the underlying Postgres error, which Better Auth otherwise swallows. */
function describeError(err: any): string {
  const c = err?.cause;
  if (c?.code || c?.table) {
    return `${c.message?.split("\n")[0]} [${c.code}] table=${c.table} column=${c.column}`;
  }
  return err?.message?.split("\n")[0] ?? String(err);
}

async function main() {
  console.log("\n── Building Postgres (PGlite) from drizzle-kit DDL ──");
  const { client, db } = await buildDb();
  console.log("  ✓ schema applied (11 tables)");

  // Mirrors lib/auth.ts exactly.
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-0123456789abcdefghijklmnopqrstuvwxyz-abcdef",
    database: drizzleAdapter(db as any, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "matchat",
      useSecureCookies: false,
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
    },
    user: {
      additionalFields: {
        username: { type: "string", required: true, unique: true },
        displayName: { type: "string", required: false },
        bio: { type: "string", required: false },
        image: { type: "string", required: false },
      },
    },
  });

  // ── 1. Registration ────────────────────────────────────────────────────────
  console.log("\n── 1. signUpEmail ──");
  let signedUpUserId: string | undefined;
  try {
    const res = await auth.api.signUpEmail({ body: CREDS as any });
    signedUpUserId = res?.user?.id;
    check(!!signedUpUserId, "signUpEmail returned a user", `id=${signedUpUserId}`);
  } catch (err: any) {
    check(false, "signUpEmail returned a user", describeError(err));
  }

  const u = await count(client, "users");
  const a = await count(client, "accounts");
  const s = await count(client, "sessions");
  check(u === 1, "users row created", `count=${u}`);
  check(a === 1, "accounts row created (credential link)", `count=${a}`);
  check(s === 1, "sessions row created (auto sign-in)", `count=${s}`);

  if (signedUpUserId) {
    const acct = await client.query<{ id: string; provider_id: string; has_pw: boolean }>(
      `SELECT id, provider_id, (password IS NOT NULL) AS has_pw FROM accounts WHERE user_id = $1`,
      [signedUpUserId]
    );
    const row = acct.rows[0];
    check(
      !!row && row.provider_id === "credential" && row.has_pw,
      "account row is a credential account with a stored password hash"
    );
  }

  // ── 2. Login ───────────────────────────────────────────────────────────────
  console.log("\n── 2. signInEmail ──");
  try {
    const res = await auth.api.signInEmail({
      body: { email: CREDS.email, password: CREDS.password },
      asResponse: false,
    } as any);
    check(!!(res as any)?.user?.id, "signInEmail succeeded with correct password");
    check((await count(client, "sessions")) === 2, "second session row created", `count=${await count(client, "sessions")}`);
  } catch (err: any) {
    check(false, "signInEmail succeeded with correct password", describeError(err));
  }

  try {
    await auth.api.signInEmail({
      body: { email: CREDS.email, password: "wrong-password-123" },
    } as any);
    check(false, "signInEmail rejects a wrong password", "it unexpectedly succeeded");
  } catch (err: any) {
    check(true, "signInEmail rejects a wrong password", err?.message?.split("\n")[0]);
  }

  // ── 3. Duplicate registration must be a clean API error ────────────────────
  console.log("\n── 3. duplicate signUpEmail ──");
  try {
    await auth.api.signUpEmail({ body: CREDS as any });
    check(false, "duplicate signup rejected", "it unexpectedly succeeded");
  } catch (err: any) {
    const msg = err?.message ?? "";
    const isCleanApiError = /USER_ALREADY_EXISTS|already exists/i.test(msg) && !err?.cause?.code;
    check(isCleanApiError, "duplicate signup rejected with a clean API error", msg.split("\n")[0]);
  }
  check((await count(client, "users")) === 1, "no partial user rows left behind by the duplicate attempt");

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log("\n── Row counts ──");
  for (const t of ["users", "accounts", "sessions", "verifications"]) {
    console.log(`  ${t.padEnd(14)} ${await count(client, t)}`);
  }

  console.log(`\n── ${failures === 0 ? "✅ ALL AUTH CHECKS PASSED" : `❌ ${failures} CHECK(S) FAILED`} ──\n`);
  await client.close();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error("harness error:", e);
  process.exit(2);
});
