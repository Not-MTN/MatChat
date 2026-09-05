import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/lib/db";
import { users, sessions, accounts, verifications } from "@/db/schema";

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
// Reproduce/verify any change here with:  npx tsx scripts/verify-signup.ts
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
} else if (process.env.BETTER_AUTH_SECRET.length < 32) {
  console.warn("⚠️ BETTER_AUTH_SECRET is shorter than 32 characters — Better Auth requires ≥32");
}

// Compute base URL safely for Better Auth (critical for Vercel + cookies + trusted origins)
function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  // HTML entity that sometimes sneaks in when copying from dashboards.
  s = s.replace(/&amp;/g, "&");
  // Strip surrounding quotes.
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  // Ensure scheme.
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  // Remove trailing slashes for consistency.
  s = s.replace(/\/+$/, "");
  try {
    new URL(s);
    return s;
  } catch {
    console.warn(`[auth] Ignoring malformed origin: ${s.slice(0, 80)}`);
    return null;
  }
}

function getBaseURL(): string {
  // Explicit overrides first (the documented way on Vercel).
  const explicit =
    normalizeOrigin(process.env.BETTER_AUTH_URL) ||
    normalizeOrigin(process.env.NEXT_PUBLIC_BETTER_AUTH_URL) ||
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  if (explicit) return explicit;

  // Vercel-provided hosts. VERCEL_PROJECT_PRODUCTION_URL is the production
  // domain (no scheme), VERCEL_URL is the current deployment's domain.
  // VERCEL_BRANCH_URL is also available on preview deployments.
  const vercelProd = normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercelProd) return vercelProd;
  const vercelBranch = normalizeOrigin(process.env.VERCEL_BRANCH_URL);
  if (vercelBranch) return vercelBranch;
  const vercelUrl = normalizeOrigin(process.env.VERCEL_URL);
  if (vercelUrl) return vercelUrl;

  // Fallback (dev)
  return "http://localhost:3000";
}

const baseURL = getBaseURL();

export const auth = betterAuth({
  baseURL,
  secret: BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: users, session: sessions, account: accounts, verification: verifications },
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
  },
  // Better Auth's built-in rate limiter is IP-keyed (default ~3 attempts per
  // 10s for sign-in/up) and auto-enables when NODE_ENV=production. That is the
  // wrong tool here: the whole demo/preview rides one shared proxy address, so
  // an IP bucket would lock every user out together. We implement our own
  // account-keyed throttle at app/api/auth/[...all]/route.ts instead
  // (lib/auth-rate-limit.ts), which cannot collide unrelated users. Keep Better
  // Auth's disabled so it doesn't double-limit in production.
  rateLimit: { enabled: false },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    // Cookie cache is intentionally DISABLED. With it on, Better Auth can answer
    // getSession from a signed `session_data` cookie for up to ~5 minutes without
    // checking the database — so a session we delete via "log out everywhere" or
    // per-device sign-out would keep working on the victim device until the cache
    // expired. Disabling it makes every auth check authoritative against the DB,
    // so revocation (Settings → Security) takes effect immediately.
    cookieCache: { enabled: false },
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
    // These are the public profile/identity columns on the `users` table. They
    // are declared here so Better Auth's model of the user (returned from
    // getSession / the session `user` object) includes them and won't treat
    // them as unknown when reading that row — the custom /api/me route and the
    // profile queries in lib/queries.ts read/write the same columns, so keeping
    // the two definitions in sync prevents a drift where Better Auth's `user`
    // silently lacks fields the rest of the app already stores.
    //
    // Only `username` is required + unique (matches the users.username unique
    // index and is set at registration). The rest are optional identity fields
    // that may be empty until the owner edits their profile.
    additionalFields: {
      username: { type: "string", required: true, unique: true },
      displayName: { type: "string", required: false },
      bio: { type: "string", required: false },
      image: { type: "string", required: false },
      /** A short current-status line shown under a person's name. */
      status: { type: "string", required: false },
      /** Free-text pronouns (e.g. "she/her"), shown as a badge by the name. */
      pronouns: { type: "string", required: false },
      /** A free-text location, e.g. "Helsinki, Finland". */
      location: { type: "string", required: false },
      /** A public website/link. */
      website: { type: "string", required: false },
    },
  },
  // Ensure server errors (including adapter/DB failures) are logged to console
  // so they appear in Vercel runtime logs instead of being swallowed as a
  // generic "Failed to create user".
  logger: {
    level: "error",
  },
  trustedOrigins: (() => {
    const urls: string[] = [];

    // Explicit
    const explicitOrigins = [
      process.env.BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_SITE_URL,
    ]
      .map((v) => normalizeOrigin(v))
      .filter((v): v is string => !!v);
    urls.push(...explicitOrigins);

    // Vercel — cover production, preview and branch deployments.
    const vercelHosts = [
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_URL,
    ]
      .map((v) => normalizeOrigin(v))
      .filter((v): v is string => !!v);
    urls.push(...vercelHosts);

    // Common Vercel preview suffix fallback: if we only know VERCEL_URL but the
    // project also has a production domain, both are already added above.
    // Also add the raw host without https normalization in case a custom domain
    // was set without scheme (normalizeOrigin already added https variant).

    // Dev fallbacks
    urls.push("http://localhost:3000", "http://localhost:3001");

    // Remove duplicates
    return Array.from(new Set(urls));
  })(),
});

export type Session = typeof auth.$Infer.Session;
