/**
 * Platform authority — the database half.
 *
 * The vocabulary (roles, capabilities, who-can-do-what) lives in
 * lib/platform-roles.ts so the browser can render the same truth without drizzle in
 * its bundle. This file is the only thing that READS or WRITES `users.platform_role`
 * on the server, which is the property the whole design depends on:
 *
 *   • one read path  → every gate asks the database now, not a cached session claim,
 *                      so a revocation lands on the next request rather than after
 *                      the next sign-in;
 *   • one write path → `setPlatformRole`, whose guards (owner-only, no self-edits,
 *                      never the last owner, always an audit row) therefore cannot be
 *                      skipped by writing a route that forgets to copy them.
 *
 * verify.ts §43 scans the server tree for writers of the column and fails the build
 * when a second door appears — the scan is the reason "only one writer" stays true
 * after the fifth person edits this area, rather than a claim in a comment.
 *
 * Note the axis this does NOT cover: `chat_participants.role` (owner/admin/member
 * inside one group) is a different kind of authority and lives in lib/queries.ts.
 * Conflating them is how "group admin" quietly becomes "site admin".
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { platformRows, platformWrite } from "@/lib/platform-write-lock";
import { platformGrants, users } from "@/db/schema";
import {
  can,
  isGrantableRole,
  normalizeRole,
  VERIFIED_ROLE,
  FORMER_STAFF_LABEL,
  STAFF_NICKNAME_MAX,
  type Capability,
  type PlatformRole,
} from "./platform-roles";

// The pure half, re-exported: server callers import from here, client callers from
// lib/platform-roles.ts, and neither can end up with a stale copy of the table.
export * from "./platform-roles";

/* ── Reading a role ────────────────────────────────────────────────────────── */

/**
 * The account's platform role, read fresh. A miss is a member: an account that
 * does not exist cannot hold power, and "member" is the answer that keeps every
 * caller from having to null-check authority.
 */
export async function getPlatformRole(db: Db, userId: string): Promise<PlatformRole> {
  const [row] = await db
    .select({ platformRole: users.platformRole })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return normalizeRole(row?.platformRole);
}

export async function hasCapability(db: Db, userId: string, capability: Capability): Promise<boolean> {
  return can(await getPlatformRole(db, userId), capability);
}

/**
 * The bulk form, for a read path that will render N names and needs to know which
 * are ticked. One query, not N — the same reasoning as every other list read in
 * lib/queries.ts.
 */
export async function verifiedIdSet(db: Db, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.platformRole, VERIFIED_ROLE)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Every ticked account — the source of the public badge and of nothing else. It is
 * intentionally narrower than the roster: the tick is display data, so this is the
 * one query whose result is safe on an unauthenticated-ish read path, and it can
 * only ever return owners.
 */
export async function verifiedAccounts(db: Db): Promise<{ id: string; username: string }[]> {
  return db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(eq(users.platformRole, VERIFIED_ROLE))
    .orderBy(users.username);
}

/* ── Finding a target by handle ────────────────────────────────────────────── */

export type StaffTarget = {
  id: string;
  username: string;
  name: string | null;
  role: PlatformRole;
  /** Their public staff alias, if any (see setStaffNickname). */
  staffNickname: string | null;
};

/**
 * Resolve a `@handle` to an account. Accepts the leading "@" because that is what
 * a person copies out of a chat.
 *
 * Case: usernames are stored exactly as registered (`[a-zA-Z0-9_.]`, so "Matin"
 * and "matin" are different handles), which means the friendly thing — looking up
 * "@Matin", typed by hand into a panel — is not the same as the indexed thing. So
 * the unique index is tried first and a case-folded read is the fallback, never a
 * replacement: an exact hit always wins, so a second "matin" cannot shadow "Matin".
 */
export async function findByUsername(db: Db, username: string): Promise<StaffTarget | null> {
  const clean = username.trim().replace(/^@+/, "");
  if (!clean) return null;
  const select = {
    id: users.id,
    username: users.username,
    name: users.name,
    platformRole: users.platformRole,
    staffNickname: users.staffNickname,
  };

  const [exact] = await db.select(select).from(users).where(eq(users.username, clean)).limit(1);
  if (exact) return toTarget(exact);

  // The fallback has to run on a miss regardless of how the handle is cased: the
  // mismatch can live on either side ("@Matin" typed against a stored `matin`, or
  // the reverse), and testing the QUERY for capitals only catches half of it. The
  // cost is a seq scan on a miss, which is why this is reached only from a
  // rate-limited, owner-only panel and a once-per-boot bootstrap — never from a
  // hot path. A `lower(username)` expression index was the alternative and is
  // deliberately absent: a UNIQUE one would forbid "Matin" and "matin" from
  // coexisting, which is a registration rule, not a lookup trick.
  const [loose] = await db
    .select(select)
    .from(users)
    .where(sql`lower(${users.username}) = lower(${clean})`)
    .limit(1);
  return loose ? toTarget(loose) : null;
}

function toTarget(row: {
  id: string;
  username: string;
  name: string | null;
  platformRole: string | null;
  staffNickname: string | null;
}): StaffTarget {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: normalizeRole(row.platformRole),
    staffNickname: row.staffNickname ?? null,
  };
}

/* ── The only writer ─────────────────────────────────────────────────────────── */

export type GrantFailure =
  /** Unknown @handle, or the handle changed between the panel loading and submitting. */
  | "unknown-target"
  /** The actor's session is valid but their role no longer grants `platform.grant`. */
  | "forbidden"
  /** Somebody tried to change their own role. */
  | "no-self-edit"
  /** Already holds exactly that role — a no-op, reported as such rather than written. */
  | "unchanged"
  /** Would leave the deployment with no owner at all. */
  | "last-owner"
  /** `member` is not a grantable rung, so it cannot be typoed into an upgrade. */
  | "not-a-staff-role";

export type GrantOutcome = { ok: true; role: PlatformRole; changed: boolean } | { ok: false; reason: GrantFailure };

/**
 * The ONLY function in the server tree that writes `users.platform_role`.
 *
 * Everything below is about one failure mode: a role system whose only control is a
 * button is one CSRF, one leaked cookie, or one over-permissive route away from
 * being anybody's. So the guards live here rather than in the route — a route can be
 * refactored by someone who did not read this comment, this cannot be reached
 * without passing them.
 *
 *   • the actor must hold `platform.grant`, re-read from the database right now,
 *     not from a session claim or from whatever the client believes;
 *   • nobody edits their own role. One rule, two holes closed: an owner cannot
 *     demote themselves out of the last owner (lockout), and cannot step down to
 *     member as a shortcut around the guards (a hidden path back in);
 *   • the last owner cannot be demoted or removed by ANYBODY, so a deployment can
 *     never lose the ability to manage itself;
 *   • every change appends a `platform_grants` row naming its author. `changed:
 *     false` writes nothing: a log of no-ops buries the rows that matter.
 */
export async function setPlatformRole(
  db: Db,
  opts: {
    /** Who is asking. Null only for the operator bootstrap, which has no human author. */
    actorId: string | null;
    targetUsername: string;
    role: PlatformRole;
    action?: "grant" | "revoke" | "bootstrap";
    note?: string | null;
    /**
     * Skip the actor-role check. ONLY the bootstrap may set this, and it says so at
     * its call site: the bootstrap exists for the moment when no owner exists yet,
     * so the check it would perform is "is the deployment owner the owner" — the
     * very thing it is there to fix. It promotes and can never demote.
     */
    assumeOperator?: boolean;
  }
): Promise<GrantOutcome> {
  const target = await findByUsername(db, opts.targetUsername);
  if (!target) return { ok: false, reason: "unknown-target" };

  const action = opts.action ?? "grant";
  const desired: PlatformRole = action === "revoke" ? "member" : opts.role;
  if (action === "grant" && !isGrantableRole(desired)) {
    return { ok: false, reason: "not-a-staff-role" };
  }

  if (opts.actorId && opts.actorId === target.id) return { ok: false, reason: "no-self-edit" };

  if (!opts.assumeOperator && !opts.actorId) return { ok: false, reason: "forbidden" };

  // Authority, owner count and current role must be read after the shared
  // platform-write lock is acquired, not from the earlier handle lookup. The
  // mutation and its audit record commit together on Neon HTTP and PGlite.
  const result = await platformWrite(db, sql`
    WITH target_row AS (
      SELECT id, username, platform_role FROM users WHERE id = ${target.id}::uuid
    ), decision AS (
      SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM target_row) THEN 'unknown-target'
        WHEN NOT ${!!opts.assumeOperator} AND NOT EXISTS (
          SELECT 1 FROM users WHERE id = ${opts.actorId}::uuid
            AND account_status = 'active' AND platform_role = 'owner'
        ) THEN 'forbidden'
        WHEN (SELECT platform_role FROM target_row) = 'owner' AND ${desired} <> 'owner'
          AND (SELECT count(*) FROM users WHERE platform_role = 'owner') <= 1 THEN 'last-owner'
        WHEN (SELECT platform_role FROM target_row) = ${desired} THEN 'unchanged'
        ELSE 'change'
      END AS state
    ), changed AS (
      UPDATE users SET platform_role = ${desired}, updated_at = now()
      WHERE id = ${target.id}::uuid AND (SELECT state FROM decision) = 'change'
      RETURNING id, username
    ), logged AS (
      INSERT INTO platform_grants (actor_id, target_id, target_username, role, action, note)
      SELECT ${opts.actorId}::uuid, id, username, ${desired}, ${action}, ${opts.note?.trim().slice(0, 300) || null}
      FROM changed RETURNING id
    )
    SELECT (SELECT state FROM decision) AS state, (SELECT count(*) FROM logged) AS logged
  `);
  const row = platformRows<{ state: string; logged: string | number }>(result)[0];
  if (!row) return { ok: false, reason: "forbidden" };
  if (row.state === "unchanged") return { ok: true, role: desired, changed: false };
  if (row.state === "change" && Number(row.logged) === 1) return { ok: true, role: desired, changed: true };
  if (row.state === "last-owner" || row.state === "unknown-target") return { ok: false, reason: row.state };
  return { ok: false, reason: "forbidden" };
}

/**
 * Has an owner ever revoked this account?
 *
 * The question the operator bootstrap has to ask before it promotes anybody, and
 * the only place the answer survives a restart: `users.platform_role` records the
 * demotion, but not that a demotion *happened*, so a reboot would read a plain
 * member and cheerfully promote them back. A revoke row is the durable "an owner
 * said no" — which is exactly the thing the env var must defer to (see
 * lib/bootstrap-owner.ts; docs/ADMIN_ROLES.md states the rule in prose).
 *
 * Deliberately any revoke, not just the most recent row: once an owner has taken a
 * role away from this account, the variable no longer speaks for it. Granting it
 * back is the same deliberate, attributable act it was the first time — from the
 * panel or `npm run admin:staff` — rather than a side effect of a redeploy.
 */
export async function wasRevoked(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: platformGrants.id })
    .from(platformGrants)
    .where(and(eq(platformGrants.targetId, userId), eq(platformGrants.action, "revoke")))
    .limit(1);
  return !!row;
}

export async function countOwners(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(eq(users.platformRole, VERIFIED_ROLE));
  return Number(row?.n ?? 0);
}

/* ── Staff nicknames: the public credit under catalog work ─────────────────── */

/**
 * The name the catalog credits a staff account under.
 *
 * Precedence, and why each rung exists:
 *   1. their nickname — a public alias they (or the owner) chose for exactly
 *      this purpose, so it is shown even if they have since left the staff
 *      (it was never their real name, which is the whole point of setting one);
 *   2. while they ARE staff — display name / name / @handle, because the
 *      catalog is public and a serving curator's public identity is fair
 *      credit for public work;
 *   3. a former staff member with no nickname — the neutral FORMER_STAFF_LABEL,
 *      because a demotion must not freeze a private person's display name onto
 *      every song they ever added.
 */
export function publicStaffLabel(user: {
  staffNickname: string | null;
  displayName: string | null;
  name: string | null;
  username: string;
  platformRole: string | null;
}): string {
  const nick = user.staffNickname?.trim();
  if (nick) return nick;
  if (normalizeRole(user.platformRole) !== "member") {
    return user.displayName?.trim() || user.name?.trim() || `@${user.username}`;
  }
  return FORMER_STAFF_LABEL;
}

export type NicknameFailure =
  | "unknown-target"
  | "forbidden"
  | "not-staff"
  | "too-long"
  | "taken";

export type NicknameOutcome =
  | { ok: true; changed: boolean; username: string; nickname: string | null }
  | { ok: false; reason: NicknameFailure };

/**
 * Set or clear a staff nickname — the ONE writer of `users.staff_nickname`,
 * with the same shape of guards as setPlatformRole so a future route cannot
 * skip them by copying the UPDATE instead of the policy:
 *
 *   • your OWN nickname, if you are staff (a curator picks their own DJ name);
 *   • ANYONE's, if you are the owner (the operator decides how their staff are
 *     credited — including a former staff member's, whose songs still credit
 *     them and may need relabelling or clearing);
 *   • nobody's otherwise. A member's nickname would be inert (the column only
 *     surfaces through catalog attribution), but inert is not harmless: it is
 *     a public label waiting for a future feature to start trusting it.
 *
 * Nicknames are case-insensitively unique (enforced by the index, pre-checked
 * here for a friendly answer), capped by STAFF_NICKNAME_MAX, and cleared with
 * an empty value. A no-op writes nothing and is reported `changed: false`.
 */
export async function setStaffNickname(
  db: Db,
  opts: {
    actorId: string;
    /** Whose nickname changes, by handle; omit (or null) for the actor's own. */
    targetUsername?: string | null;
    /** The new nickname; empty or whitespace-only clears it. */
    nickname: string;
  }
): Promise<NicknameOutcome> {
  const target = opts.targetUsername
    ? await findByUsername(db, opts.targetUsername)
    : ((await staffTargetById(db, opts.actorId)) ?? undefined);
  if (!target) return { ok: false, reason: "unknown-target" };

  const actorRole = await getPlatformRole(db, opts.actorId);
  const isSelf = target.id === opts.actorId;
  if (!isSelf && !can(actorRole, "platform.grant")) {
    return { ok: false, reason: "forbidden" };
  }
  // Self-service is a staff perk: a member setting their own nickname would
  // create a public label that no current surface has any reason to show.
  if (isSelf && actorRole === "member") return { ok: false, reason: "not-staff" };

  const cleaned = opts.nickname
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, STAFF_NICKNAME_MAX + 1)
    .trim();
  if (cleaned.length > STAFF_NICKNAME_MAX) return { ok: false, reason: "too-long" };

  const next = cleaned || null;
  if ((target.staffNickname ?? null) === next) {
    return { ok: true, changed: false, username: target.username, nickname: next };
  }

  if (next) {
    // The unique index on lower(staff_nickname) is the backstop; this read is
    // for the message, so a collision is explained instead of a 23505.
    const [clash] = await db
      .select({ username: users.username })
      .from(users)
      .where(sql`lower(${users.staffNickname}) = lower(${next}) and ${users.id} <> ${target.id}`)
      .limit(1);
    if (clash) return { ok: false, reason: "taken" };
  }

  await db.update(users).set({ staffNickname: next }).where(eq(users.id, target.id));
  return { ok: true, changed: true, username: target.username, nickname: next };
}

/** The actor as their own target, or null for an unknown/missing id. */
async function staffTargetById(db: Db, userId: string): Promise<StaffTarget | null> {
  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      platformRole: users.platformRole,
      staffNickname: users.staffNickname,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ? toTarget(row) : null;
}

/* ── The staff roster and its history ──────────────────────────────────────── */

export type StaffRow = Omit<StaffTarget, "staffNickname"> & {
  /**
   * Their public staff alias — the credit under catalog work. Named `nickname`
   * on the wire (the roster is a client-facing payload); `staffNickname` is the
   * column name and stays inside StaffTarget for the internal helpers.
   */
  nickname: string | null;
  /** When the target last acquired their current role; null if never granted in-app. */
  since: string | null;
  /** Who granted it, by handle; "deployment" for a bootstrap row. */
  grantedBy: string | null;
};
/**
 * Every account holding a staff role.
 *
 * The caller must have `staff.read` — this does NOT filter by who is asking,
 * because it returns a roster, and a roster must never be reconstructible from a
 * public endpoint. See `verifiedAccounts` for the deliberately-public slice.
 */
export async function listStaff(db: Db): Promise<StaffRow[]> {
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      platformRole: users.platformRole,
      staffNickname: users.staffNickname,
    })
    .from(users)
    .where(sql`${users.platformRole} <> 'member'`)
    .orderBy(desc(users.platformRole), users.username);
  if (rows.length === 0) return [];

  // Newest grant per target, in one query rather than one lookup per staff member.
  // The actor's handle comes from a LEFT JOIN, not a correlated subquery: a
  // subquery here silently returns nothing once the actor has renamed themselves,
  // and "we cannot tell who did this" is exactly the question the table exists to
  // answer. The join follows the current row, so the log stays readable.
  const grants = await db
    .selectDistinctOn([platformGrants.targetId], {
      targetId: platformGrants.targetId,
      role: platformGrants.role,
      action: platformGrants.action,
      actorUsername: users.username,
      createdAt: platformGrants.createdAt,
    })
    .from(platformGrants)
    .leftJoin(users, eq(users.id, platformGrants.actorId))
    .where(inArray(platformGrants.targetId, rows.map((r) => r.id)))
    .orderBy(platformGrants.targetId, desc(platformGrants.createdAt));
  const byTarget = new Map(grants.map((g) => [g.targetId, g]));

  return rows.map((r) => {
    const role = normalizeRole(r.platformRole);
    const g = byTarget.get(r.id);
    // A grant row only counts when it describes the role they hold *now*, or
    // "since" becomes a date from somebody's previous job title.
    const current = g && g.action !== "revoke" && g.role === role ? g : undefined;
    return {
      id: r.id,
      username: r.username,
      name: r.name,
      role,
      nickname: r.staffNickname ?? null,
      since: current ? current.createdAt.toISOString() : null,
      grantedBy: current ? (current.actorUsername ?? "deployment") : null,
    };
  });
}

export type GrantLogRow = {
  id: string;
  action: string;
  role: string;
  targetUsername: string;
  actorUsername: string | null;
  note: string | null;
  createdAt: string;
};

/** The tail of the audit log — how a change gets explained after the fact. */
export async function listGrants(db: Db, limit = 50): Promise<GrantLogRow[]> {
  const rows = await db
    .select({
      id: platformGrants.id,
      action: platformGrants.action,
      role: platformGrants.role,
      targetUsername: platformGrants.targetUsername,
      note: platformGrants.note,
      createdAt: platformGrants.createdAt,
      actorUsername: users.username,
    })
    .from(platformGrants)
    // See listStaff: a join, so a renamed operator is still readable in the log.
    .leftJoin(users, eq(users.id, platformGrants.actorId))
    .orderBy(desc(platformGrants.createdAt))
    .limit(Math.min(Math.max(1, limit), 200));
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    role: r.role,
    targetUsername: r.targetUsername,
    actorUsername: r.actorUsername ?? null,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
  }));
}
