import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import * as schema from "@/db/schema";
import { logger } from "@/lib/log";

/**
 * Single database handle type used across the app and by scripts/verify.ts.
 * Query helpers in lib/queries.ts accept this so they can be exercised against
 * a real Postgres (PGlite) without a live Neon connection.
 */
export type Db = NeonHttpDatabase<typeof schema>;

const MISSING_DB = [
  "[db] DATABASE_URL is not set, so no database client was created.",
  "Set DATABASE_URL to your Neon connection string.",
  "Locally: create a .env.local file containing DATABASE_URL=...",
  "On Vercel: add DATABASE_URL under Project → Settings → Environment Variables.",
].join("\n");

/**
 * Normalizes a DATABASE_URL that was copy-pasted from the Neon dashboard or
 * from an HTML page. Common pitfalls we handle:
 *  - `&amp;` (HTML-escaped `&`) when copied from a rendered page → `&`
 *  - surrounding single/double quotes or backticks
 *  - leading/trailing whitespace / newlines (Vercel UI sometimes preserves them)
 */
function sanitizeDatabaseUrl(raw: string): string {
  let s = raw.trim();
  // Strip surrounding quotes/backticks that are not part of the URL.
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith("`") && s.endsWith("`"))
  ) {
    s = s.slice(1, -1).trim();
  }
  // HTML entity decoding – the user's bug report literally contained `&amp;`.
  s = s.replace(/&amp;/g, "&").replace(/&#38;/g, "&").replace(/&#x26;/gi, "&");
  // Remove stray whitespace/newlines inside the value that may have been
  // introduced by line-wrapping in the Vercel env-var UI.
  s = s.replace(/\s+/g, "");
  return s;
}

/**
 * A stand-in that fails loudly the moment it is *used*, rather than at import.
 *
 * Why not just throw at module scope? `next build` statically prerenders pages,
 * which loads this module (via lib/auth.ts) without a database present. Throwing
 * on import would make the build require DATABASE_URL.
 *
 * Why not return a bare `{}` (the previous behaviour)? That turned a missing env
 * var into an opaque "db.select is not a function" TypeError from deep inside a
 * request handler, which is very hard to trace on a serverless platform. This
 * was a real contributor to how long the registration bug took to diagnose.
 *
 * Property *access* returns a throwing proxy instead of throwing immediately, so
 * import-time introspection (e.g. better-auth's drizzleAdapter reading
 * `db.transaction`) stays safe while any real query still reports the cause.
 */
function unavailableDb(): Db {
  const throwingFn = new Proxy(function () {} as unknown as object, {
    apply() {
      throw new Error(MISSING_DB);
    },
    get() {
      throw new Error(MISSING_DB);
    },
  });

  return new Proxy({} as Db, {
    get(_target, prop) {
      // Never masquerade as a thenable, and stay inert for internal symbols.
      if (typeof prop === "symbol" || prop === "then") return undefined;
      return throwingFn;
    },
    has() {
      return false;
    },
  });
}

/** Module-scoped name for the shared demo handle (see installDemoDb). */
const DEMO_KEY = "__MATCHAT_DEMO_DB__";

declare global {
  var __MATCHAT_DEMO_DB__: unknown;
}

/**
 * Used by instrumentation.ts to hand the booted in-memory demo database to the
 * rest of the app. When set, createDb() returns it instead of a Neon client.
 */
export function installDemoDb(demoDb: unknown): void {
  (globalThis as Record<string, unknown>)[DEMO_KEY] = demoDb;
}

function createDb(): Db {
  const rawUrl = process.env.DATABASE_URL;
  if (rawUrl) {
    const databaseUrl = sanitizeDatabaseUrl(rawUrl);

    // Warn if sanitization changed the value - hints at a copy-paste error.
    if (databaseUrl !== rawUrl.trim() && process.env.NODE_ENV === "production") {
      logger.warn("DATABASE_URL was sanitized (HTML entities, quotes or whitespace removed) — check the env var for stray characters", { code: "db_url_sanitized" });
    }

    // Quick shape validation so a malformed URL fails with a clear message
    // instead of an opaque `fetch failed` deep inside the Neon driver.
    try {
      // URL will throw for obviously bad strings.
      new URL(databaseUrl);
    } catch {
      logger.error("DATABASE_URL is malformed and will not connect", undefined, { code: "db_url_malformed", prefix: databaseUrl.slice(0, 80) });
    }

    // `channel_binding=require` is recommended by Neon for direct TCP
    // connections but the HTTP driver (`@neondatabase/serverless` + fetch)
    // does not use SCRAM channel binding. Keeping the param is harmless for
    // recent driver versions, but if Vercel logs show `fetch failed` with
    // sandbox / TLS errors, try removing it. We keep it as-is and just log.
    if (databaseUrl.includes("channel_binding=require") && process.env.NODE_ENV !== "production") {
      // No-op; documented for debugging.
    }

    try {
      return drizzle(neon(databaseUrl), { schema });
    } catch (err) {
      logger.error("failed to create the Neon client", err, { code: "db_client_failed" });
      return unavailableDb();
    }
  }

  // No DATABASE_URL: instrumentation boots a seeded in-memory Postgres before
  // the server handles requests — explicit MATCHAT_DEMO=1, or automatically in
  // development so a plain `npm run dev` has a working database.
  const demo = (globalThis as Record<string, unknown>)[DEMO_KEY];
  if (demo) return demo as unknown as Db;

  // Demo was expected to boot without DATABASE_URL, so don't warn here — the
  // seeded handle is installed by instrumentation before real queries run.
  if (process.env.MATCHAT_DEMO === "1") return unavailableDb();

  // In development the demo fallback is expected and instrumentation logs its
  // own success/failure, so this stub path only needs to be loud in
  // production, where a missing DATABASE_URL is a misconfiguration.
  if (process.env.NODE_ENV === "production") {
    logger.error("DATABASE_URL is missing — every database query will fail", { code: "db_url_missing" });
  }
  return unavailableDb();
}

export const db: Db = createDb();

export * from "@/db/schema";
