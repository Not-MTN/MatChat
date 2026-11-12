import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db";

/**
 * Serialize staff role and suspension writes across serverless instances. The
 * lock and mutation are separate statements in one transaction: under READ
 * COMMITTED the mutation gets a fresh snapshot *after* any lock wait.
 * Never acquire this lock for ordinary requests or while waiting on a network
 * call. Direct SQL maintenance that bypasses this helper must be coordinated
 * by the operator separately.
 */
export async function platformWrite(db: Db, mutation: SQL): Promise<unknown> {
  const name = "matchat:platform-authority:v1";
  const lock = sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`;
  if (typeof db.batch === "function") {
    const results = await db.batch([db.execute(lock), db.execute(mutation)]);
    return results[1];
  }
  return db.transaction(async (tx) => {
    await tx.execute(lock);
    return tx.execute(mutation);
  });
}

/** Both Neon HTTP and PGlite result shapes are accepted. */
export function platformRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
