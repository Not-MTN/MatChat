/**
 * Which Vercel Blob store should take the next upload — the "overflow" half of
 * the pool model described in lib/blob-stores.ts.
 *
 * ── THE PROBLEM ──────────────────────────────────────────────────────────────
 * Vercel does not answer "how full is this store?" cheaply: the only way to
 * know is to `list()` every object and add the sizes up, an advanced operation
 * that pages 1,000 objects at a time. Doing that per upload is out of the
 * question, and finding out a store is full by having the upload fail is what
 * this exists to stop.
 *
 * ── THE LEDGER ───────────────────────────────────────────────────────────────
 * So the app keeps its own count in `blob_store_usage`, one row per store:
 *
 *   • every write the app makes adds its size (proxied uploads know the exact
 *     length; presigned uploads are counted when /api/uploads/complete measures
 *     what actually arrived);
 *   • every delete subtracts the size the store reported for the object;
 *   • the nightly cleanup job replaces the estimate with the truth from `list()`,
 *     so drift (a delete that raced a crash, an object written by hand in the
 *     dashboard) never compounds;
 *   • a store that REFUSES a write for lack of room is marked `full_at` on the
 *     spot, so no second upload is sent there until reconciliation says otherwise.
 *
 * `chooseBlobStore` reads that ledger and returns the first store in fill order
 * whose remaining room fits the upload. Everything in here is best-effort by
 * design: a missing table, a failed query or an unreachable database makes the
 * choice less informed — it never makes an upload fail. The storage layer's own
 * fallback chain (next store, then the local/database backends) is the safety
 * net when the ledger is wrong.
 */
import { inArray, sql } from "drizzle-orm";
import { blobStoreUsage } from "@/db/schema";
import type { Db } from "./db";
import { increment, logger } from "./log";
import {
  allBlobStores,
  sameStore,
  storeAuth,
  storeAuthKind,
  storeCapacityBytes,
  storeId,
  writableStoresFor,
  type BlobAuth,
  type BlobPool,
  type BlobStoreRef,
} from "./blob-stores";

/** How long a store that failed a write (for any reason) is skipped by this process. */
const FAILURE_COOLDOWN_MS = 5 * 60_000;
/** How long a store that refused a write for lack of room is skipped by this process. */
const FULL_COOLDOWN_MS = 6 * 60 * 60_000;
/** How long a ledger read is reused before the database is asked again. */
const USAGE_CACHE_MS = 15_000;
/** Stop paging a store's listing after this many pages (1,000 objects each). */
const MAX_LIST_PAGES = 500;

export type BlobUsageRow = {
  store: string;
  bytes: number;
  objects: number;
  fullAt: Date | null;
  reconciledAt: Date | null;
};

/* ── Process-level memory ──────────────────────────────────────────────────── */

const cooldownUntil = new Map<string, number>();
const usageCache = new Map<string, { row: BlobUsageRow; at: number }>();
let ledgerReady: Promise<void> | null = null;
let ledgerWarnedAt = 0;
const exhaustedWarnedAt = new Map<BlobPool, number>();

/** Test-only: forget cooldowns and cached ledger rows. */
export function __resetBlobUsageCache(): void {
  cooldownUntil.clear();
  usageCache.clear();
  exhaustedWarnedAt.clear();
  ledgerReady = null;
  ledgerWarnedAt = 0;
}

/** Whether an error from the store reads like "no room left" rather than a hiccup. */
export function isBlobQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /quota|exceed|storage (?:limit|full)|out of space|no space|insufficient|suspended|402|payment required|usage limit|over (?:the |your )?limit/i.test(
    msg
  );
}

/**
 * Remember that a store just failed a write, so the next choice skips it.
 * `kind: "full"` is remembered longer, and also persisted to the ledger by the
 * caller (see markBlobStoreFull) so every instance learns it.
 */
export function noteBlobStoreFailure(ref: BlobStoreRef, kind: "full" | "error" = "error"): void {
  const until = Date.now() + (kind === "full" ? FULL_COOLDOWN_MS : FAILURE_COOLDOWN_MS);
  const id = storeId(ref);
  cooldownUntil.set(id, Math.max(cooldownUntil.get(id) ?? 0, until));
  increment(kind === "full" ? "storage.blob_store_full" : "storage.blob_store_failed");
}

export function blobStoreOnCooldown(ref: BlobStoreRef, now = Date.now()): boolean {
  const until = cooldownUntil.get(storeId(ref));
  if (!until) return false;
  if (until <= now) {
    cooldownUntil.delete(storeId(ref));
    return false;
  }
  return true;
}

/* ── Database plumbing ─────────────────────────────────────────────────────── */

async function handle(db?: Db): Promise<Db> {
  return db ?? (await import("./db")).db;
}

function isMissingLedgerTable(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const e = cur as { message?: unknown; code?: unknown; cause?: unknown };
    const msg = typeof e.message === "string" ? e.message : "";
    if (e.code === "42P01" || (/blob_store_usage/i.test(msg) && /does not exist/i.test(msg))) return true;
    cur = e.cause;
  }
  return false;
}

/**
 * The migration creates the table; this is the self-heal for a deployment that
 * runs code newer than its schema (the same courtesy lib/storage.ts extends to
 * `file_objects`). Idempotent, so racing instances are harmless.
 */
async function ensureLedgerTable(db: Db): Promise<void> {
  if (!ledgerReady) {
    ledgerReady = (async () => {
      await db.execute(
        sql.raw(`
        CREATE TABLE IF NOT EXISTS "blob_store_usage" (
          "store" text PRIMARY KEY NOT NULL,
          "bytes" bigint DEFAULT 0 NOT NULL,
          "objects" integer DEFAULT 0 NOT NULL,
          "full_at" timestamp with time zone,
          "reconciled_at" timestamp with time zone,
          "updated_at" timestamp with time zone DEFAULT now() NOT NULL
        )
      `)
      );
    })();
  }
  try {
    await ledgerReady;
  } catch (err) {
    ledgerReady = null;
    throw err;
  }
}

/** Run a ledger statement; create the table and retry once if it is missing. */
async function withLedger<T>(db: Db, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isMissingLedgerTable(err)) throw err;
    await ensureLedgerTable(db);
    return run();
  }
}

/** A ledger problem is logged (throttled), never thrown: routing is advisory. */
function ledgerProblem(what: string, err: unknown): void {
  increment("storage.blob_ledger_failed");
  const now = Date.now();
  if (now - ledgerWarnedAt < 60_000) return;
  ledgerWarnedAt = now;
  logger.warn(`blob usage ledger: ${what} failed — routing continues without it`, {
    code: "blob_ledger_failed",
    error: err,
  });
}

function toRow(raw: typeof blobStoreUsage.$inferSelect): BlobUsageRow {
  return {
    store: raw.store,
    bytes: Number(raw.bytes ?? 0),
    objects: Number(raw.objects ?? 0),
    fullAt: raw.fullAt ?? null,
    reconciledAt: raw.reconciledAt ?? null,
  };
}

/* ── Reads ─────────────────────────────────────────────────────────────────── */

/**
 * Ledger rows for the given stores (missing rows are simply absent — a store
 * nobody has written to yet). Served from a short process cache; a failure
 * yields whatever is cached, else an empty map.
 */
export async function readBlobUsage(refs: BlobStoreRef[], db?: Db): Promise<Map<string, BlobUsageRow>> {
  const now = Date.now();
  const out = new Map<string, BlobUsageRow>();
  const stale: string[] = [];
  for (const ref of refs) {
    const id = storeId(ref);
    const cached = usageCache.get(id);
    if (cached && now - cached.at < USAGE_CACHE_MS) out.set(id, cached.row);
    else stale.push(id);
  }
  if (stale.length === 0) return out;

  try {
    const conn = await handle(db);
    const rows = await withLedger(conn, () =>
      conn.select().from(blobStoreUsage).where(inArray(blobStoreUsage.store, stale))
    );
    const seen = new Set<string>();
    for (const raw of rows) {
      const row = toRow(raw);
      usageCache.set(row.store, { row, at: now });
      out.set(row.store, row);
      seen.add(row.store);
    }
    // Remember the absence too, or every upload re-asks about a fresh store.
    for (const id of stale) {
      if (seen.has(id)) continue;
      const row: BlobUsageRow = { store: id, bytes: 0, objects: 0, fullAt: null, reconciledAt: null };
      usageCache.set(id, { row, at: now });
      out.set(id, row);
    }
  } catch (err) {
    ledgerProblem("read", err);
    for (const id of stale) {
      const cached = usageCache.get(id);
      if (cached) out.set(id, cached.row);
    }
  }
  return out;
}

/** Every store's ledger row plus its configured capacity — for health/CLI views. */
export async function blobUsageReport(db?: Db): Promise<
  Array<
    BlobUsageRow & {
      pool: BlobPool;
      index: number;
      capacityBytes: number;
      configured: boolean;
      /** Which credential holds the store: a read-write token, or its id over OIDC. */
      auth: "token" | "oidc" | null;
    }
  >
> {
  const refs = allBlobStores();
  const usage = await readBlobUsage(refs, db);
  return refs.map((ref) => {
    const row = usage.get(storeId(ref)) ?? {
      store: storeId(ref),
      bytes: 0,
      objects: 0,
      fullAt: null,
      reconciledAt: null,
    };
    return {
      ...row,
      pool: ref.pool,
      index: ref.index,
      capacityBytes: storeCapacityBytes(ref),
      configured: !!storeAuth(ref),
      auth: storeAuthKind(ref),
    };
  });
}

/* ── The choice ────────────────────────────────────────────────────────────── */

/**
 * The store a new object of `bytes` addressed to `pool` should be written to,
 * or null when no Vercel Blob store is configured at all (the caller mints a
 * legacy key and the local/database chain takes it).
 *
 * Fill order is the configured order: store #1 until it is full, then #2, and
 * so on — so the operator can watch one store fill and add the next in time.
 * A store on cooldown (it just failed a write) or marked full in the ledger is
 * skipped. When nothing has room on paper the least-full store is returned
 * anyway: the estimate may be pessimistic, and refusing to try would turn an
 * accounting guess into a user-visible failure.
 */
export async function chooseBlobStore(
  pool: BlobPool,
  bytes: number,
  opts: { db?: Db; exclude?: BlobStoreRef[] } = {}
): Promise<BlobStoreRef | null> {
  const all = writableStoresFor(pool);
  if (all.length === 0) return null;
  // Excluding a store can never mean "no store": a pool with one member keeps
  // it, and the retry simply tries the same store again.
  const notExcluded = all.filter((m) => !opts.exclude?.some((x) => sameStore(x, m)));
  const members = notExcluded.length > 0 ? notExcluded : all;

  const now = Date.now();
  const live = members.filter((m) => !blobStoreOnCooldown(m, now));
  const candidates = live.length > 0 ? live : members;
  if (candidates.length === 1) return candidates[0];

  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const usage = await readBlobUsage(candidates, opts.db);
  let roomiest: { ref: BlobStoreRef; room: number } | null = null;
  let roomiestFull: { ref: BlobStoreRef; room: number } | null = null;
  for (const ref of candidates) {
    const row = usage.get(storeId(ref));
    const room = storeCapacityBytes(ref) - (row?.bytes ?? 0);
    if (row?.fullAt) {
      if (!roomiestFull || room > roomiestFull.room) roomiestFull = { ref, room };
      continue;
    }
    if (room >= size) return ref;
    if (!roomiest || room > roomiest.room) roomiest = { ref, room };
  }

  const last = exhaustedWarnedAt.get(pool) ?? 0;
  if (now - last > 10 * 60_000) {
    exhaustedWarnedAt.set(pool, now);
    increment("storage.blob_pool_exhausted");
    logger.warn(`every Vercel Blob store in the "${pool}" pool is at capacity — add another store to it`, {
      code: "blob_pool_exhausted",
      pool,
      stores: candidates.length,
    });
  }
  return roomiest?.ref ?? roomiestFull?.ref ?? candidates[0];
}

/* ── Writes to the ledger ──────────────────────────────────────────────────── */

function bump(id: string, deltaBytes: number, deltaObjects: number): void {
  const cached = usageCache.get(id);
  if (!cached) return;
  cached.row = {
    ...cached.row,
    bytes: Math.max(0, cached.row.bytes + deltaBytes),
    objects: Math.max(0, cached.row.objects + deltaObjects),
  };
}

/** An object of `bytes` was just written to `ref`. Never throws. */
export async function recordBlobWrite(ref: BlobStoreRef, bytes: number, db?: Db): Promise<void> {
  const size = Math.max(0, Math.floor(Number(bytes) || 0));
  const id = storeId(ref);
  bump(id, size, 1);
  try {
    const conn = await handle(db);
    const now = new Date();
    await withLedger(conn, () =>
      conn
        .insert(blobStoreUsage)
        .values({ store: id, bytes: size, objects: 1, updatedAt: now })
        .onConflictDoUpdate({
          target: blobStoreUsage.store,
          set: {
            bytes: sql`${blobStoreUsage.bytes} + ${size}`,
            objects: sql`${blobStoreUsage.objects} + 1`,
            updatedAt: now,
          },
        })
    );
  } catch (err) {
    ledgerProblem("write", err);
  }
}

/** An object of `bytes` was just deleted from `ref`. Never throws. */
export async function recordBlobDelete(ref: BlobStoreRef, bytes: number, db?: Db): Promise<void> {
  const size = Math.max(0, Math.floor(Number(bytes) || 0));
  const id = storeId(ref);
  bump(id, -size, -1);
  try {
    const conn = await handle(db);
    const now = new Date();
    const cap = storeCapacityBytes(ref);
    // Enough room again (below 90% of capacity) lifts a "full" mark early, so
    // a store the operator cleaned out is used before the nightly reconcile.
    const clearBelow = Number.isFinite(cap) ? Math.floor(cap * 0.9) : null;
    await withLedger(conn, () =>
      conn
        .update(blobStoreUsage)
        .set({
          bytes: sql`greatest(0, ${blobStoreUsage.bytes} - ${size})`,
          objects: sql`greatest(0, ${blobStoreUsage.objects} - 1)`,
          fullAt:
            clearBelow === null
              ? null
              : sql`case when greatest(0, ${blobStoreUsage.bytes} - ${size}) < ${clearBelow} then null else ${blobStoreUsage.fullAt} end`,
          updatedAt: now,
        })
        .where(sql`${blobStoreUsage.store} = ${id}`)
    );
  } catch (err) {
    ledgerProblem("delete", err);
  }
}

/** The store refused a write for lack of room: remember it here and in the ledger. */
export async function markBlobStoreFull(ref: BlobStoreRef, db?: Db): Promise<void> {
  noteBlobStoreFailure(ref, "full");
  const id = storeId(ref);
  const cached = usageCache.get(id);
  if (cached) cached.row = { ...cached.row, fullAt: new Date() };
  try {
    const conn = await handle(db);
    const now = new Date();
    await withLedger(conn, () =>
      conn
        .insert(blobStoreUsage)
        .values({ store: id, bytes: 0, objects: 0, fullAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: blobStoreUsage.store,
          set: { fullAt: sql`coalesce(${blobStoreUsage.fullAt}, ${now})`, updatedAt: now },
        })
    );
  } catch (err) {
    ledgerProblem("mark full", err);
  }
}

/* ── Reconciliation ────────────────────────────────────────────────────────── */

/** The one SDK call reconciliation needs, in the shape @vercel/blob's `list` has. */
export type BlobListFn = (
  options: BlobAuth & { cursor?: string; limit?: number }
) => Promise<{ blobs: Array<{ size: number }>; cursor?: string; hasMore: boolean }>;

/**
 * Replace every store's estimate with what the store itself reports. Meant for
 * the maintenance job: it is one advanced operation per 1,000 objects per
 * store, per run — nothing at upload time. A store that cannot be listed keeps
 * its estimate and is counted in `blob_store_reconcile_failed`.
 */
export async function reconcileBlobUsage(
  db: Db,
  list: BlobListFn,
  now: Date = new Date()
): Promise<Record<string, number>> {
  const stats = { blob_stores_reconciled: 0, blob_stores_full: 0, blob_store_reconcile_failed: 0 };
  for (const ref of allBlobStores()) {
    const auth = storeAuth(ref);
    if (!auth) continue;
    const id = storeId(ref);
    try {
      let bytes = 0;
      let objects = 0;
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await list({ ...auth, cursor, limit: 1000 });
        for (const blob of page.blobs) {
          bytes += Number(blob.size) || 0;
          objects += 1;
        }
        cursor = page.hasMore ? page.cursor : undefined;
        pages += 1;
      } while (cursor && pages < MAX_LIST_PAGES);

      const cap = storeCapacityBytes(ref);
      const full = Number.isFinite(cap) && bytes >= cap;
      await withLedger(db, () =>
        db
          .insert(blobStoreUsage)
          .values({ store: id, bytes, objects, fullAt: full ? now : null, reconciledAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: blobStoreUsage.store,
            set: {
              bytes,
              objects,
              fullAt: full ? sql`coalesce(${blobStoreUsage.fullAt}, ${now})` : null,
              reconciledAt: now,
              updatedAt: now,
            },
          })
      );
      usageCache.set(id, { row: { store: id, bytes, objects, fullAt: full ? now : null, reconciledAt: now }, at: Date.now() });
      if (!full) cooldownUntil.delete(id);
      stats.blob_stores_reconciled += 1;
      if (full) stats.blob_stores_full += 1;
    } catch (err) {
      stats.blob_store_reconcile_failed += 1;
      logger.warn(`could not reconcile Vercel Blob store ${id}`, { code: "blob_reconcile_failed", store: id, error: err });
    }
  }
  return stats;
}
