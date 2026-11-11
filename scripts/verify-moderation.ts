import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schema from "../db/schema";
import { accountIsActive, activeSessionExists, changeSuspension } from "../lib/moderation";
import type { Db } from "../lib/db";

async function main() {
  const client = new PGlite();
  const raw = drizzle(client, { schema });
  await migrate(raw, { migrationsFolder: "db/migrations" });
  const db = raw as unknown as Db;
  const ids: Record<string, string> = {};
  for (const role of ["owner", "admin", "member", "curator"]) {
    const [u] = await db.insert(schema.users).values({ username: role, email: `${role}@example.com`, platformRole: role }).returning({ id: schema.users.id });
    ids[role] = u.id;
  }
  await db.insert(schema.sessions).values({ token: "member-token", userId: ids.member, expiresAt: new Date(Date.now() + 60_000) });
  assert.equal(await activeSessionExists(db, ids.member, "member-token"), true);
  assert.equal(await changeSuspension(db, ids.member, ids.admin, "suspend", "abuse"), false);
  assert.equal(await changeSuspension(db, ids.admin, ids.owner, "suspend", "abuse"), false);
  assert.equal(await changeSuspension(db, ids.admin, ids.admin, "suspend", "abuse"), false);
  await db.execute(sql`CREATE FUNCTION refuse_mod_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$`);
  await db.execute(sql`CREATE TRIGGER refuse_mod_audit BEFORE INSERT ON moderation_actions FOR EACH ROW EXECUTE FUNCTION refuse_mod_audit()`);
  await assert.rejects(() => changeSuspension(db, ids.admin, ids.member, "suspend", "abuse"));
  assert.equal(await accountIsActive(db, ids.member), true);
  assert.equal(await activeSessionExists(db, ids.member, "member-token"), true);
  await db.execute(sql`DROP TRIGGER refuse_mod_audit ON moderation_actions`);
  assert.equal(await changeSuspension(db, ids.admin, ids.member, "suspend", "abuse"), true);
  assert.equal(await accountIsActive(db, ids.member), false);
  assert.equal(await activeSessionExists(db, ids.member, "member-token"), false);
  assert.equal((await db.select().from(schema.sessions).where(eq(schema.sessions.userId, ids.member))).length, 0);
  assert.equal(await changeSuspension(db, ids.admin, ids.member, "suspend", "duplicate"), false);
  assert.equal((await db.select().from(schema.moderationActions)).length, 1);
  assert.equal(await changeSuspension(db, ids.owner, ids.admin, "suspend", "policy"), true);
  assert.equal(await changeSuspension(db, ids.admin, ids.curator, "suspend", "not active"), false);
  assert.equal(await changeSuspension(db, ids.owner, ids.admin, "reinstate", "appeal"), true);
  assert.equal(await changeSuspension(db, ids.admin, ids.member, "reinstate", "appeal"), true);
  assert.equal(await accountIsActive(db, ids.member), true);
  assert.equal(await activeSessionExists(db, ids.member, "member-token"), false);
  assert.deepEqual((await db.select().from(schema.moderationActions)).map((a) => a.action), ["suspend", "suspend", "reinstate", "reinstate"]);
  await client.close();
  console.log("Moderation authority, audit, session revocation and reinstatement checks passed.");
}
void main();
