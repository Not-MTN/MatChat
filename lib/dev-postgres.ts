import { tmpdir } from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";

/**
 * Local development database server — a real PostgreSQL server spawned on
 * 127.0.0.1, backed by the embedded-postgres binaries (npm), with the
 * checked-in drizzle migrations applied on first boot.
 *
 * WHY a standalone server instead of an in-process database?
 *
 * In dev, Turbopack compiles every route/layout into its own module graph and
 * every graph gets its own copy of lib/db.ts state. An in-process database
 * (PGlite) was therefore opened once per bundle — several Postgres runtimes
 * hammering the same data directory, which corrupted the data and aborted the
 * WASM runtime. Only a single shared server with plain TCP connections gives
 * every bundle (auth route, chats route, page layout, …) one consistent
 * database. Embedded-postgres is a devDependency, so `npm run dev` still needs
 * zero configuration: instrumentation.ts starts this server before the
 * dev server accepts requests.
 *
 * Configuration (all optional):
 *   LOCAL_DB_PORT       – port to listen on            (default 54329)
 *   LOCAL_DB_DATA_DIR   – where the cluster lives      (default os.tmpdir()/matchat-dev-pg)
 *   LOCAL_DB_PASSWORD   – password of the postgres role (default "matchat-dev-pg")
 *
 * Set DATABASE_URL to use a Neon (or any) hosted database instead — this whole
 * module is then never touched.
 */

export const LOCAL_DB_DATABASE = "postgres";
export const LOCAL_DB_USER = "postgres";

export function localDbPort(): number {
  const raw = process.env.LOCAL_DB_PORT;
  const port = raw ? Number(raw) : 54329;
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 54329;
}

export function localDbDataDir(): string {
  return process.env.LOCAL_DB_DATA_DIR || `${tmpdir()}/matchat-dev-pg`;
}

export function localDbPassword(): string {
  return process.env.LOCAL_DB_PASSWORD || "matchat-dev-pg";
}

export function localDbConfig() {
  return {
    host: "127.0.0.1",
    port: localDbPort(),
    user: LOCAL_DB_USER,
    password: localDbPassword(),
    database: LOCAL_DB_DATABASE,
  };
}

/** Quick TCP-level check: is a Postgres answering on our port with our creds? */
async function canConnect(timeoutMs = 400): Promise<boolean> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    ...localDbConfig(),
    connectionTimeoutMillis: timeoutMs,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Apply the checked-in migrations, but only when the schema is missing, and
 * under an advisory lock so concurrent callers (dev boot compiles each route
 * bundle separately, so several module graphs may run this at once) cannot
 * both try to CREATE TABLE the same relations.
 */
async function applyMigrationsIfNeeded(): Promise<void> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ ...localDbConfig() });
  await client.connect();
  try {
    // Postgres advisory lock, keyed to this app. Serialises migration runs
    // across every module graph/process sharing the dev database.
    await client.query("SELECT pg_advisory_lock(440814273)");
    try {
      const res = await client.query("SELECT to_regclass('public.users') IS NULL AS missing");
      if (res.rows[0]?.missing === false) {
        return; // schema already present — nothing to do
      }
      const migrationsDir = path.resolve(/* turbopackIgnore: true */ process.cwd(), "db/migrations");
      const files = fs.existsSync(/* turbopackIgnore: true */ migrationsDir)
        ? fs.readdirSync(/* turbopackIgnore: true */ migrationsDir)
            .filter((f) => f.endsWith(".sql"))
            .sort()
        : [];
      if (files.length === 0) {
        console.warn(`[db] No migrations found in ${migrationsDir} — schema will be empty.`);
      }
      for (const file of files) {
        const sql = fs.readFileSync(/* turbopackIgnore: true */ path.join(migrationsDir, file), "utf8");
        for (const raw of sql.split("--> statement-breakpoint")) {
          const stmt = raw.trim();
          if (stmt) await client.query(stmt);
        }
        console.warn(`[db] Applied migration ${file}`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(440814273)").catch(() => {});
    }
  } finally {
    await client.end().catch(() => {});
  }
}

let serverPromise: Promise<boolean> | null = null;

/**
 * Start (or adopt) the local dev Postgres and make sure the schema exists.
 * Idempotent per process; resolves true when a usable server is listening.
 * No-op when DATABASE_URL is configured or in production.
 */
export async function ensureLocalPostgres(): Promise<boolean> {
  if (process.env.DATABASE_URL || process.env.NODE_ENV === "production") {
    return false;
  }
  serverPromise ??= startLocalPostgres();
  return serverPromise;
}

async function startLocalPostgres(): Promise<boolean> {
  const port = localDbPort();
  const dataDir = localDbDataDir();
  const fresh = !fs.existsSync(/* turbopackIgnore: true */ path.join(dataDir, "PG_VERSION"));

  console.warn(
    `[db] DATABASE_URL is not set — using the local dev Postgres on 127.0.0.1:${port} ` +
      `(data: ${dataDir}). Set DATABASE_URL to use Neon instead.`
  );

  // Already running (previous boot survived, or developer started one)?
  if (await canConnect(400)) {
    console.warn("[db] Adopting an already-running local Postgres.");
    await applyMigrationsIfNeeded();
    return true;
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const cluster = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: LOCAL_DB_USER,
    password: localDbPassword(),
    authMethod: "scram-sha-256",
    persistent: true, // keep data between runs (default true; be explicit)
    // 127.0.0.1 only — never expose the dev database to the network.
    postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
    onLog: () => {},
    onError: (e) => console.error("[db] postgres:", e),
  });

  if (fresh) {
    fs.mkdirSync(/* turbopackIgnore: true */ dataDir, { recursive: true });
    await cluster.initialise();
  }

  try {
    await cluster.start();
  } catch {
    // Another boot's server may still be releasing the port; adopt it if it
    // comes up within a moment, otherwise surface the failure.
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await canConnect(500)) {
        console.warn("[db] Adopting an already-running local Postgres.");
        await applyMigrationsIfNeeded();
        return true;
      }
    }
    throw new Error(
      `[db] Could not start the local Postgres on 127.0.0.1:${port}. ` +
        "Is another Postgres already running on that port? Set LOCAL_DB_PORT to a free port."
    );
  }
  console.warn(`[db] Local Postgres started on 127.0.0.1:${port}.`);
  await applyMigrationsIfNeeded();
  return true;
}
