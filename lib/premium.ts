/**
 * MatChat Premium: the server half. The one writer of the entitlement, the status
 * readers, and the grant log.
 *
 * ── THE ONE WRITER ────────────────────────────────────────────────────────────
 * `setPremiumEntitlement` is the only function in the server tree allowed to write
 * `users.premium_granted_at` / `premium_expires_at`. It follows the same shape as
 * `setPlatformRole` (lib/permissions.ts), for the same reason: a paywall whose only
 * control is a button is one over-permissive route away from being free for
 * everyone, or from being handed out by a person who should not be able to. So the
 * guards live here, and verify.ts scans for any other writer.
 *
 *   • the actor must hold `premium.grant`, re-read from the database inside the lock;
 *   • nobody grants or revokes their own premium (the same rule as roles, for the same
 *     reason: a self-comp is a grant with no second pair of eyes);
 *   • every change appends a `premium_grants` row naming its author, and a revoke of
 *     an account with nothing to revoke writes nothing — a no-op is not an event.
 *
 * ── WHY PREMIUM IS NOT A PAYMENT (YET) ────────────────────────────────────────
 * Nothing here takes money. Staff grant premium from the Staff panel for a duration.
 * When a billing provider exists, its webhook should call `setPremiumEntitlement` as
 * a system actor — which means widening the actor rule, a decision for its own
 * change, not something to slip in here.
 */
import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { platformWrite, platformRows } from "@/lib/platform-write-lock";
import { premiumGrants, users } from "@/db/schema";
import { can, PLATFORM_ROLES } from "@/lib/platform-roles";
import { findByUsername, getPlatformRole } from "@/lib/permissions";
import {
  premiumExpiryFor,
  type PremiumAppearanceField,
  type PremiumDurationId,
  type PremiumGrantLogRow,
} from "@/lib/premium-policy";
import { premiumIsLive } from "@/lib/premium-sql";

export type PremiumFailure =
  | "forbidden"
  | "unknown-target"
  | "no-self-edit"
  | "bad-duration";

export type PremiumOutcome =
  | { ok: true; changed: boolean; active: boolean; expiresAt: string | null }
  | { ok: false; reason: PremiumFailure };

/**
 * Give or take away premium. A grant must name a duration (see PREMIUM_DURATIONS);
 * a revoke takes none. `actorId` is required — premium has no bootstrap path.
 */
export async function setPremiumEntitlement(
  db: Db,
  opts: {
    actorId: string;
    targetUsername: string;
    action: "grant" | "revoke";
    duration?: PremiumDurationId;
    note?: string | null;
  }
): Promise<PremiumOutcome> {
  if (opts.action === "grant" && !opts.duration) return { ok: false, reason: "bad-duration" };

  const target = await findByUsername(db, opts.targetUsername);
  if (!target) return { ok: false, reason: "unknown-target" };
  if (target.id === opts.actorId) return { ok: false, reason: "no-self-edit" };

  const expiresAt = opts.action === "grant" && opts.duration ? premiumExpiryFor(opts.duration) : null;
  const expiresIso = expiresAt ? expiresAt.toISOString() : null;
  const note = opts.note?.trim().slice(0, 300) || null;

  // Derived from the capability table, not written out: the roles allowed to grant
  // premium are whichever ones the ladder says hold `premium.grant`.
  const grantRoles = PLATFORM_ROLES.filter((r) => can(r, "premium.grant"));
  const grantRoleList = sql.join(
    grantRoles.map((r) => sql`${r}`),
    sql`, `
  );

  const result = await platformWrite(db, sql`
    WITH target_row AS (
      SELECT id, username, premium_granted_at FROM users WHERE id = ${target.id}::uuid
    ), decision AS (
      SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM target_row) THEN 'unknown-target'
        WHEN NOT EXISTS (
          SELECT 1 FROM users WHERE id = ${opts.actorId}::uuid
            AND account_status = 'active' AND platform_role IN (${grantRoleList})
        ) THEN 'forbidden'
        WHEN ${opts.action}::text = 'revoke' AND (SELECT premium_granted_at FROM target_row) IS NULL THEN 'unchanged'
        ELSE 'change'
      END AS state
    ), changed AS (
      UPDATE users SET
        premium_granted_at = CASE WHEN ${opts.action}::text = 'grant' THEN now() ELSE NULL END,
        premium_expires_at = ${expiresIso}::timestamptz,
        updated_at = now()
      WHERE id = ${target.id}::uuid AND (SELECT state FROM decision) = 'change'
      RETURNING id, username
    ), logged AS (
      INSERT INTO premium_grants (actor_id, target_id, target_username, action, expires_at, note)
      SELECT ${opts.actorId}::uuid, id, username, ${opts.action}::text, ${expiresIso}::timestamptz, ${note}::text
      FROM changed
      RETURNING id
    )
    SELECT (SELECT state FROM decision) AS state, (SELECT count(*) FROM logged) AS logged
  `);

  const row = platformRows<{ state: string; logged: string | number }>(result)[0];
  if (!row) return { ok: false, reason: "forbidden" };
  if (row.state === "unchanged") {
    return { ok: true, changed: false, active: false, expiresAt: null };
  }
  if (row.state === "change" && Number(row.logged) === 1) {
    return {
      ok: true,
      changed: true,
      active: opts.action === "grant",
      expiresAt: opts.action === "grant" ? expiresIso : null,
    };
  }
  if (row.state === "unknown-target") return { ok: false, reason: "unknown-target" };
  return { ok: false, reason: "forbidden" };
}

/** Whether an account may grant premium at all — the panel's and the route's first check. */
export async function canGrantPremium(db: Db, userId: string): Promise<boolean> {
  return can(await getPlatformRole(db, userId), "premium.grant");
}

/**
 * An account's premium status, as the database judges it right now. `expiresAt` is
 * only set while premium is live; null with `active` means lifetime.
 */
export async function getPremiumStatus(
  db: Db,
  userId: string
): Promise<{ active: boolean; expiresAt: string | null }> {
  const [row] = await db
    .select({ live: premiumIsLive, expiresAt: users.premiumExpiresAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const active = Boolean(row?.live);
  return {
    active,
    expiresAt: active && row?.expiresAt ? row.expiresAt.toISOString() : null,
  };
}

/**
 * What a profile PATCH needs to decide its premium writes: whether the account is
 * entitled, and the RAW stored values. Raw on purpose — the gated view would show a
 * lapsed account's banner as empty and so let a write through that overwrites it.
 */
export async function getPremiumWriteContext(
  db: Db,
  userId: string
): Promise<{
  entitled: boolean;
  stored: Partial<Record<PremiumAppearanceField, string | null>>;
}> {
  const [row] = await db
    .select({
      live: premiumIsLive,
      bannerImage: users.bannerImage,
      themePrimary: users.themePrimary,
      themeAccent: users.themeAccent,
      avatarDecoration: users.avatarDecoration,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return {
    entitled: Boolean(row?.live),
    stored: {
      bannerImage: row?.bannerImage ?? null,
      themePrimary: row?.themePrimary ?? null,
      themeAccent: row?.themeAccent ?? null,
      avatarDecoration: row?.avatarDecoration ?? null,
    },
  };
}

/** The recent premium changes, newest first. Staff-only: the route gates it. */
export async function listPremiumGrants(db: Db, limit = 50): Promise<PremiumGrantLogRow[]> {
  const rows = await db
    .select({
      id: premiumGrants.id,
      action: premiumGrants.action,
      targetUsername: premiumGrants.targetUsername,
      actorUsername: users.username,
      expiresAt: premiumGrants.expiresAt,
      note: premiumGrants.note,
      createdAt: premiumGrants.createdAt,
    })
    .from(premiumGrants)
    .leftJoin(users, eq(users.id, premiumGrants.actorId))
    .orderBy(desc(premiumGrants.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    targetUsername: r.targetUsername,
    actorUsername: r.actorUsername ?? null,
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    note: r.note ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}
