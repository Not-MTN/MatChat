import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import { Pool } from "pg";
import { drizzle as drizzleNodePg } from "drizzle-orm/node-postgres";
import { localDbConfig } from "@/lib/dev-postgres";
import * as schema from "@/db/schema";

/**
 * Single database handle type used across the app and by scripts/verify.ts.
 * Query helpers in lib/queries.ts accept this so they can be exercised against
 * a real Postgres (PGlite) without a live Neon connection.
 */
export type Db = NeonHttpDatabase<typeof schema>;

/**
 * Database selection
 *
 *   1. DATABASE_URL set  → Neon (HTTP driver). This is the production path
 *      (Vercel) and the explicit local path for anyone who wants a real hosted
 *      database.
 *
 *   2. Development, no DATABASE_URL → a standalone local PostgreSQL server on
 *      127.0.0.1 (see lib/dev-postgres.ts). It is started automatically by
 *      instrumentation.ts before the dev server accepts requests and needs no
 *      configuration — `npm run dev` just works, with real Postgres semantics
 *      and the checked-in drizzle migrations applied on first boot.
 *
 *      It must be a separate server rather than an in-process database:
 *      Next.js dev compiles each route/layout into its own module graph, so an
 *      in-process handle would be duplicated once per bundle and each copy
 *      would fight over the same files (this actually corrupted the data and
 *      crashed PGlite's WASM runtime). TCP connections to one shared server
 *      sidestep that entirely.
 *
 *   3. Production without DATABASE_URL → a stand-in that fails loudly the
 *      moment it is *used*, never silently. (Deployment misconfiguration must
 *      be visible, not mysterious.)
 */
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

// ── Local dev database (standalone Postgres, see lib/dev-postgres.ts) ────────
//
// Note: the pg Pool is created synchronously on purpose. Query builders are
// built synchronously (`db.select(...).from(...)`) and every route/layout
// bundle imports this module on first use — an async initialisation step in
// here made the very first signup/login of a cold boot race the pool creation
// and fail with 500s. A Pool opens its connections lazily on the first actual
// query, and instrumentation.ts has already started the server and applied the
// migrations before the dev server accepts any request, so constructing the
// handle immediately is both safe and race-free.
function localDevDb(): Db {
  const pool = new Pool({
    ...localDbConfig(),
    max: 10,
  });
  // Without a handler, an idle pooled client dying (e.g. the dev Postgres
  // shutting down when the dev server stops) raises an unhandled 'error'
  // event and crashes the process. Log it instead; queries in flight fail on
  // their own and the UI retries.
  pool.on("error", (err) => {
    console.error("[db] Local dev Postgres pool error:", err.message);
  });
  // Same cast as scripts/verify.ts: the node-postgres drizzle surface is
  // identical to the Neon one for everything lib/queries.ts and the auth
  // adapter use.
  return drizzleNodePg(pool, { schema }) as unknown as Db;
}

function createDb(): Db {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl) {
    return drizzle(neon(databaseUrl), { schema });
  }

  if (process.env.NODE_ENV === "production") {
    console.error("⚠️  DATABASE_URL is missing — every database query will fail.");
    return unavailableDb();
  }

  return localDevDb();
}

export const db: Db = createDb();

export * from "@/db/schema";
