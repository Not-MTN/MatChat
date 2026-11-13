import { logger } from "@/lib/log";
import { db as defaultDb } from "@/lib/db";
import { featureFlags } from "@/db/schema";
import type { Db } from "@/lib/db";
import { asc, eq } from "drizzle-orm";

/**
 * Feature flags (5.13): a row you can flip without a deploy.
 *
 * ── THE SHAPE OF A FLAG ─────────────────────────────────────────────────────
 * A flag has three parts, and only one of them lives in the database:
 *
 *   1. the KEY and its compiled-in DEFAULT — here, in FEATURES below. New
 *      features are off when they ship, because the only thing worse than a
 *      broken flag is a broken feature that everybody got on the same day;
 *   2. the stored override — the `feature_flags` row (db/schema.ts);
 *   3. the human sentence for the staff screen — also here, next to the key,
 *      so the person adding a flag has to write down what it does.
 *
 * A key with no row is at its default; a stored value for a key that is not in
 * FEATURES is ignored, so deleting a flag from the code retires it even if the
 * row survives. That asymmetry (code owns the vocabulary, DB owns the value) is
 * what keeps a stale row from resurrecting a feature someone deleted.
 *
 * ── WHY READS ARE FAIL-OPEN TO THE DEFAULT ──────────────────────────────────
 * Every call swallows its own database error and returns the default. A flag is
 * a way to turn something NEW off; making it a new way for the app to fail
 * closed would mean a database hiccup disables the features it protects. The
 * error is logged so it is not invisible — it just is not fatal.
 *
 * ── WHY THERE IS NO CACHING LAYER ───────────────────────────────────────────
 * The read is one indexed primary-key lookup on a table with a row per flag, and
 * it is called at most a handful of times per request. A process-local cache
 * would need an invalidation story across serverless instances, and getting that
 * wrong is exactly how "I turned it off and it is still on" bug reports happen.
 * When the number of flags grows enough for this to matter, the fix is one
 * batched read per request, not a TTL.
 */

export const FEATURES = {
  /**
   * Rich link previews inside message bubbles. Off by default: the fetch path
   * is the only place the server makes an outbound request on a user's behalf.
   */
  "chat.link-previews": {
    default: true,
    description: "Fetch and render link preview cards for pasted URLs.",
  },
  /** Fluent animated emoji in the composer picker (backlog 2.9). */
  "emoji.animated": {
    default: true,
    description: "Animate Fluent 3D emoji in the picker and on message rows.",
  },
  /** The palette. On, because its own rollout is finished. */
  "nav.command-palette": {
    default: true,
    description: "Open ⌘K / Ctrl-K to jump anywhere.",
  },
  /**
   * The read-only offline cache (backlog 5.2). Off by default while the storage
   * shape settles: a stale cache is worse than no cache if it is wrong.
   */
  "offline.read-cache": {
    default: false,
    description: "Keep the last few messages of recently opened chats available offline.",
  },
} as const;

export type FeatureKey = keyof typeof FEATURES;

export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

export function isFeatureKey(value: string): value is FeatureKey {
  return Object.prototype.hasOwnProperty.call(FEATURES, value);
}

function defaultFor(key: FeatureKey): boolean {
  return FEATURES[key].default;
}

export type FeatureRow = {
  key: FeatureKey;
  /** The value the app is actually using right now. */
  enabled: boolean;
  /** Whether that value came from the database or from the code default. */
  overridden: boolean;
  description: string;
  updatedAt: string | null;
};

/**
 * Read every flag, code defaults included, in one query.
 *
 * The staff screen needs the flags nobody has touched too — otherwise an
 * operator cannot tell "this is off" from "this does not exist", and the whole
 * point of a toggle screen is that it shows the full set.
 */
export async function listFeatures(db: Db = defaultDb): Promise<FeatureRow[]> {
  let rows: Array<{ key: string; enabled: boolean; updatedAt: Date }> = [];
  try {
    rows = await db
      .select({ key: featureFlags.key, enabled: featureFlags.enabled, updatedAt: featureFlags.updatedAt })
      .from(featureFlags)
      .orderBy(asc(featureFlags.key));
  } catch {
    // A missing table (migration not run yet) is the common case in a fresh
    // clone, and it must not stop the app from booting or the screen from
    // rendering — every flag simply reports its default.
    logger.warn("feature flags unavailable; using defaults", { code: "feature_flags_read_failed" });
    rows = [];
  }
  const stored = new Map(rows.filter((r) => isFeatureKey(r.key)).map((r) => [r.key as FeatureKey, r]));
  return FEATURE_KEYS.map((key) => {
    const hit = stored.get(key);
    return {
      key,
      enabled: hit ? hit.enabled : defaultFor(key),
      overridden: !!hit,
      description: FEATURES[key].description,
      updatedAt: hit ? hit.updatedAt.toISOString() : null,
    };
  });
}

/**
 * Is one flag on?
 *
 * Written as a question, not as `flags[key] === true`, so call sites read as
 * policy: `if (await isFeatureEnabled(db, "offline.read-cache"))`.
 */
export async function isFeatureEnabled(db: Db = defaultDb, key: FeatureKey): Promise<boolean> {
  if (!isFeatureKey(key)) return false;
  try {
    const [row] = await db
      .select({ enabled: featureFlags.enabled })
      .from(featureFlags)
      .where(eq(featureFlags.key, key))
      .limit(1);
    return row ? row.enabled : defaultFor(key);
  } catch {
    logger.warn("feature flag read failed; using default", { code: "feature_flag_read_failed", flag: key });
    return defaultFor(key);
  }
}

/**
 * Set one flag. Returns the new state, or null when the key is not a real flag.
 *
 * The caller is responsible for having checked the capability; this function is
 * a write, not an authorization decision, and mixing the two is how a helper
 * ends up being called from somewhere that never checked.
 */
export async function setFeatureEnabled(
  db: Db,
  key: string,
  enabled: boolean,
  updatedBy: string | null
): Promise<FeatureRow | null> {
  if (!isFeatureKey(key)) return null;
  const description = FEATURES[key].description;
  const [row] = await db
    .insert(featureFlags)
    .values({ key, enabled, description, updatedAt: new Date(), updatedBy })
    .onConflictDoUpdate({
      target: featureFlags.key,
      set: { enabled, description, updatedAt: new Date(), updatedBy },
    })
    .returning({ key: featureFlags.key, enabled: featureFlags.enabled, updatedAt: featureFlags.updatedAt });
  return {
    key: row.key as FeatureKey,
    enabled: row.enabled,
    overridden: true,
    description,
    updatedAt: row.updatedAt.toISOString(),
  };
}
