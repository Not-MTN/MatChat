import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/lib/db";
import { users, sessions, accounts, verifications } from "@/db/schema";

// Safe diagnostic wrapper around the drizzle adapter.
// Logs (sanitized) exactly what Better Auth sends when creating "account" rows
// (the step after createUser during registration).
// Never logs passwords, tokens, secrets or full URLs.
function createDiagnosingDrizzleAdapter(dbInstance: any, cfg: any) {
  const base = drizzleAdapter(dbInstance, cfg);
  return (options: any) => {
    const adapter: any = base(options);
    const origCreate = adapter.create;
    if (origCreate) {
      adapter.create = async (args: any) => {
        if (args.model === "account") {
          const d = { ...args.data };
          // Better Auth linkAccount for "credential" often omits "id".
          // Our accounts.id is a required PK with no server default.
          // Supply one here so the INSERT succeeds (using the same uuid strategy).
          if (!d.id) {
            d.id = crypto.randomUUID();
            args.data = d; // ensure the real insert gets it
          }
          if (d.password) d.password = `[REDACTED-HASH:${d.password.length || 0}]`;
          for (const k of Object.keys(d)) {
            if (/token|secret|key|url/i.test(k) && typeof d[k] === "string") d[k] = "[REDACTED]";
          }
          console.error("[DIAG-ACCOUNT] create ATTEMPT:", {
            keys: Object.keys(args.data || {}),
            providerId: args.data?.providerId,
            accountId: args.data?.accountId,
            hasUserId: !!args.data?.userId,
            hasPassword: "password" in (args.data || {}),
            hasId: "id" in (args.data || {}),
            id: args.data?.id,
            idType: typeof args.data?.id,
            data: d,
          });
        }
        try {
          const res = await origCreate(args);
          if (args.model === "account") {
            console.error("[DIAG-ACCOUNT] create SUCCESS id=", res?.id);
          }
          return res;
        } catch (err: any) {
          if (args.model === "account") {
            console.error("[DIAG-ACCOUNT] create FAILED:", {
              message: err?.message,
              code: err?.code,
              constraint: err?.constraint,
              detail: err?.detail,
              table: err?.table,
              column: err?.column,
              cause: err?.cause?.message,
            });
          }
          throw err;
        }
      };
    }
    return adapter;
  };
}

// Production safety note (non-fatal so build doesn't break)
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

// Compute base URL safely for Better Auth (critical for Vercel + cookies + trusted origins)
function getBaseURL(): string {
  // Explicit override (recommended for production)
  if (process.env.BETTER_AUTH_URL) {
    return process.env.BETTER_AUTH_URL;
  }
  
  // Vercel production / preview URLs
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  
  // Fallback (dev)
  return "http://localhost:3000";
}

const baseURL = getBaseURL();

export const auth = betterAuth({
  baseURL,
  secret: BETTER_AUTH_SECRET,
  database: createDiagnosingDrizzleAdapter(db, {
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
    // CRITICAL: our users.id is uuid() column. Better Auth default generateId() produces
    // 32-char alphanumeric strings which are invalid for Postgres uuid type.
    // "uuid" tells Better Auth to use crypto.randomUUID() so inserts succeed.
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
  // so they appear in Vercel runtime logs (instead of being swallowed as generic "Failed to create user").
  logger: {
    level: "error",
  },
  trustedOrigins: (() => {
    const urls: string[] = [];
    
    // Explicit
    if (process.env.BETTER_AUTH_URL) urls.push(process.env.BETTER_AUTH_URL);
    if (process.env.NEXT_PUBLIC_BETTER_AUTH_URL) urls.push(process.env.NEXT_PUBLIC_BETTER_AUTH_URL);
    
    // Vercel
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      urls.push(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
    }
    if (process.env.VERCEL_URL) {
      urls.push(`https://${process.env.VERCEL_URL}`);
    }
    
    // Dev fallbacks
    urls.push("http://localhost:3000", "http://localhost:3001");
    
    // Remove duplicates
    return Array.from(new Set(urls));
  })(),
});

export type Session = typeof auth.$Infer.Session;
