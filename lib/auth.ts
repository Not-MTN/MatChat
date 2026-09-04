import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/lib/db";
import { users, sessions, accounts, verifications } from "@/db/schema";
import { getAllowedAuthHosts, getAuthFallbackUrl, getTrustedAuthOrigins } from "@/lib/auth-hosts";

// ─────────────────────────────────────────────────────────────────────────────
// ID generation — read this before touching db/schema.ts
//
// Better Auth's drizzle adapter hard-codes:
//     supportsUUIDs: config.provider === "pg" ? true : false
//
// Combined with advanced.database.generateId: "uuid", the core adapter factory
// computes `shouldGenerateId = !supportsUUIDs` → false, so Better Auth generates
// NO ids in JavaScript and emits `default` in the INSERT, delegating to Postgres.
//
// Consequence: every table Better Auth writes to MUST be able to supply its own
// primary key. That means one of:
//   • a uuid column with a server default  → uuid().defaultRandom()
//   • a JS-side default                    → text().$defaultFn(() => crypto.randomUUID())
//
// A bare `text("id").primaryKey()` has neither and fails with SQLSTATE 23502
// (null value in column "id" violates not-null constraint). This is what broke
// registration: users/accounts/sessions all insert in sequence, so fixing one
// table only moved the failure to the next. accounts.id, sessions.id and
// verifications.id all carry $defaultFn for this reason.
//
// $defaultFn is JS-side only — it produces no DDL change, so no migration.
//
// Reproduce/verify any change here with:  npm run verify
// ─────────────────────────────────────────────────────────────────────────────

// Production safety note (non-fatal so build doesn't break).
// Vercel MUST have BETTER_AUTH_SECRET set for production.
const BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ||
  // Long dev-only fallback (>= 32 chars). Never use real secrets here.
  "dev-fallback-secret-64-characters-long-for-better-auth-local-build-only-1234567890abcdef";

if (!process.env.BETTER_AUTH_SECRET) {
  if (process.env.NODE_ENV === "production") {
    console.warn("⚠️ BETTER_AUTH_SECRET is missing — set it in Vercel for auth to work");
  } else {
    console.warn("⚠️ Using development secret for Better Auth (set BETTER_AUTH_SECRET in production)");
  }
}

const allowedAuthHosts = getAllowedAuthHosts();
const authFallbackUrl = getAuthFallbackUrl();
const trustedAuthOrigins = getTrustedAuthOrigins();

export const auth = betterAuth({
  // Dynamic baseURL is required for preview environments where the hostname is
  // only known per request (Vercel preview URLs, Arena/E2B sandbox previews).
  // Without this, Better Auth falls back to localhost during dev/build and then
  // rejects real browser origins/callbacks from the preview host.
  baseURL: {
    allowedHosts: allowedAuthHosts,
    fallback: authFallbackUrl,
    protocol: "auto",
  },
  secret: BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: users, session: sessions, account: accounts, verification: verifications },
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  advanced: {
    // CRITICAL: our users.id is a uuid column. Better Auth's default generateId()
    // produces 32-char alphanumeric strings which are invalid for Postgres uuid.
    // "uuid" makes ids valid — but see the note at the top of this file: it also
    // means the database/Drizzle must supply every primary key.
    database: {
      generateId: "uuid",
    },
    cookiePrefix: "matchat",
    useSecureCookies: process.env.NODE_ENV === "production",
    defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
  },
  plugins: [nextCookies()],
  user: {
    additionalFields: {
      username: { type: "string", required: true, unique: true },
      displayName: { type: "string", required: false },
      bio: { type: "string", required: false },
      image: { type: "string", required: false },
    },
  },
  // Ensure server errors (including adapter/DB failures) are logged to console
  // so they appear in Vercel runtime logs instead of being swallowed as a
  // generic "Failed to create user".
  logger: {
    level: "error",
  },
  trustedOrigins: trustedAuthOrigins,
});

export type Session = typeof auth.$Infer.Session;
