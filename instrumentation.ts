/**
 * Runs once when the Next.js server boots, and must complete before the server
 * accepts requests (see the Next.js instrumentation.js docs).
 *
 * Development has no DATABASE_URL by default, so we start the local dev
 * Postgres (lib/dev-postgres.ts) here — eagerly awaited, so every request
 * handler in every route bundle connects to a ready database and the very
 * first signup/login request cannot race schema creation.
 *
 * When DATABASE_URL is set (or in production) this is a no-op and the normal
 * Neon client from lib/db.ts is used.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "production") return;
  if (process.env.DATABASE_URL) return;

  try {
    const { ensureLocalPostgres } = await import("@/lib/dev-postgres");
    await ensureLocalPostgres();
    console.log("[db] Local dev database ready.");
  } catch (err) {
    console.error("[db] Could not initialise the local dev database:", err);
  }
}
