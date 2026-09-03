import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import * as schema from "@/db/schema";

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

function createDb(): Db {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl) {
    return drizzle(neon(databaseUrl), { schema });
  }

  if (process.env.NODE_ENV === "production") {
    console.error("⚠️  DATABASE_URL is missing — every database query will fail.");
  } else {
    console.warn("⚠️  DATABASE_URL is not set — using an inert db stub (queries will throw).");
  }
  return unavailableDb();
}

export const db: Db = createDb();

export * from "@/db/schema";
