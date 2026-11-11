import { and, eq, gt } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { sessions, users } from "@/db/schema";
import type { Db } from "@/lib/db";
import { platformRows, platformWrite } from "@/lib/platform-write-lock";

/** Fail closed: unknown status, deleted user, or database error is not active. */
export async function accountIsActive(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.accountStatus, "active"))).limit(1);
  return !!row;
}
/** Used for an already-open stream; both revocation and suspension must be rechecked. */
export async function activeSessionExists(db: Db, userId: string, token: string): Promise<boolean> {
  const [row] = await db.select({ id: sessions.id }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.userId, userId), eq(sessions.token, token), gt(sessions.expiresAt, new Date()), eq(users.accountStatus, "active"))).limit(1);
  return !!row;
}

/**
 * Single statement: verify authority and target hierarchy at write time, flip the
 * status, revoke all sessions, and append the audit entry. PostgreSQL guarantees
 * the write and audit commit or roll back together, including on Neon HTTP.
 * Nobody may act on themselves or on an owner; admins cannot act on admins.
 */
export async function changeSuspension(db: Db, actorId: string, targetId: string, action: "suspend" | "reinstate", reason: string): Promise<boolean> {
  const desired = action === "suspend" ? "suspended" : "active";
  const prior = action === "suspend" ? "active" : "suspended";
  const output = await platformWrite(db, sql`
    WITH changed AS (
      UPDATE users AS target SET account_status = ${desired}, updated_at = now()
      WHERE target.id = ${targetId}::uuid AND target.id <> ${actorId}::uuid
        AND target.account_status = ${prior}
        AND target.platform_role IN ('member', 'curator', 'admin')
        AND EXISTS (
          SELECT 1 FROM users AS actor WHERE actor.id = ${actorId}::uuid
          AND actor.account_status = 'active'
          AND (actor.platform_role IN ('owner') OR (actor.platform_role IN ('admin') AND target.platform_role IN ('member','curator')))
        )
      RETURNING target.id, target.username
    ), removed AS (
      DELETE FROM sessions WHERE user_id IN (SELECT id FROM changed) RETURNING id
    ), listening AS (
      DELETE FROM listening_sessions WHERE ${action} = 'suspend' AND host_id IN (SELECT id FROM changed) RETURNING id
    ), cancelled AS (
      UPDATE scheduled_messages SET status = 'failed', last_error = 'Account suspended'
      WHERE ${action} = 'suspend' AND status = 'pending' AND user_id IN (SELECT id FROM changed)
      RETURNING id
    ), logged AS (
      INSERT INTO moderation_actions (actor_id, target_id, target_username, action, reason)
      SELECT ${actorId}::uuid, id, username, ${action}, ${reason} FROM changed RETURNING id
    )
    SELECT id FROM logged
  `);
  return platformRows<{ id: string }>(output).length === 1;
}
