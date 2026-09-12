#!/usr/bin/env tsx
/**
 * Staff roles from a terminal — the operator's second door.
 *
 *   npm run admin:staff -- list
 *   npm run admin:staff -- grant @lina curator --note "launch catalog"
 *   npm run admin:staff -- grant matin owner
 *   npm run admin:staff -- revoke lina
 *
 * ── WHY THIS EXISTS WHEN THE ENV VAR ALSO DOES ──────────────────────────────
 * MATCHAT_OWNER_USERNAMES solves "the deployment needs a first owner", which is a
 * boot-time, one-directional problem. This solves the other case: a self-hosted
 * operator who wants to hand out a curator role at 11pm without redeploying, or
 * revoke one after someone leaves the project. Both go through
 * `setPlatformRole` — the same guards the HTTP route goes through (owner-only, no
 * self-edits, never the last owner, one audit row per change) — because a CLI that
 * wrote the column directly would be a second, unguarded copy of the entire
 * security model, and the one with no authentication in front of it.
 *
 * It is NOT a way to bypass those rules: running this with DATABASE_URL pointed at
 * the production database needs no privilege the app does not already assume of
 * whoever can read that connection string. Losing the audit trail is why the
 * `actor` matters here: pass `--as you@example.com` and the grant log records a
 * human, so a shared shell does not erase who did it. Without it the row says what
 * it can: that a shell did it.
 */
import { countOwners, findByUsername, listGrants, listStaff, setPlatformRole } from "../lib/permissions";
import { ROLE_LABELS, PLATFORM_ROLES, normalizeRole } from "../lib/platform-roles";

const USAGE = `usage:
  npm run admin:staff -- list
  npm run admin:staff -- grant <@handle> <${PLATFORM_ROLES.filter((r) => r !== "member").join("|")}> [--note "..."] [--as <email>]
  npm run admin:staff -- revoke <@handle> [--note "..."] [--as <email>]
  npm run admin:staff -- roles            # print the ladder and its capabilities
  requires DATABASE_URL`;

/** `--flag value` / `--flag=value` reader over the raw args. */
function flag(args: string[], name: string): string | undefined {
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const [verb, ...rest] = process.argv.slice(2);

  // `roles` answers from the table in lib/platform-roles.ts and needs no database,
  // so it stays valid before DATABASE_URL exists at all — which is the moment an
  // operator is most likely to ask "so what would granting this actually do?".
  if (verb === "roles") {
    const { CAPABILITIES, ROLE_CAPS } = await import("../lib/platform-roles");
    for (const role of PLATFORM_ROLES) {
      const caps = CAPABILITIES.filter((c) => ROLE_CAPS[role].has(c));
      console.log(`${ROLE_LABELS[role].padEnd(15)} ${caps.length ? caps.join(", ") : "—"}`);
    }
    return;
  }

  if (!verb) {
    console.error(USAGE);
    process.exit(2);
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.\n\n" + USAGE);
    process.exit(2);
  }

  // Same handle the app and the other CLI jobs use (see scripts/run-cleanup.ts), so
  // a role that "works from the shell but not in the UI" cannot be a driver or an
  // SSL-configuration difference between the two.
  const { db } = await import("@/lib/db");

  {
    if (verb === "list") {
      const [staff, owners, log] = await Promise.all([listStaff(db), countOwners(db), listGrants(db, 10)]);
      console.log(staff.length === 0 ? "No staff accounts yet." : `Staff (${staff.length}), ${owners} owner(s):`);
      for (const s of staff) {
        console.log(
          `  @${s.username.padEnd(22)} ${ROLE_LABELS[s.role].padEnd(15)}` +
            `${s.since ? `since ${s.since.slice(0, 10)}  ` : "seeded          "}` +
            `${s.grantedBy ? `by ${s.grantedBy}` : ""}`
        );
      }
      if (log.length) {
        console.log("\nRecent changes:");
        for (const g of log) {
          console.log(`  ${g.createdAt.slice(0, 16)}  ${g.action} ${g.role} → @${g.targetUsername}${g.actorUsername ? ` (by @${g.actorUsername})` : ""}`);
        }
      }
      return;
    }

    if (verb === "grant" || verb === "revoke") {
      const handle = rest[0];
      const roleArg = verb === "grant" ? rest[1] : "member";
      if (!handle || (verb === "grant" && !roleArg)) {
        console.error(USAGE);
        process.exit(2);
      }
      // Checked as a STRING, not after normalizing: `normalizeRole` turns a typo
      // into "member" on purpose, which is right for a read path and wrong for a
      // command line — `--role owenr` must not silently demote somebody.
      if (!(PLATFORM_ROLES as readonly string[]).includes(roleArg)) {
        console.error(`unknown role "${roleArg}" (expected ${PLATFORM_ROLES.join(" | ")})`);
        process.exit(2);
      }
      const role = normalizeRole(roleArg);
      const target = await findByUsername(db, handle);
      if (!target) {
        console.error(`No account with handle ${handle}. Sign them up first — this tool will not invent a user.`);
        process.exit(1);
      }
      const outcome = await setPlatformRole(db, {
        // `--as` is a claim about who stood at the shell, recorded so a shared
        // terminal does not launder the trail. It is not authentication: nothing
        // here can verify it, which is exactly why the audit row is written with it
        // rather than instead of the guard checks.
        actorId: await actorId(db, flag(rest, "as")),
        targetUsername: target.username,
        role,
        action: verb === "revoke" ? "revoke" : "grant",
        note: flag(rest, "note") ?? "via scripts/admin.ts",
        // The CLI is the operator's own database access, so it is in the same trust
        // class as the bootstrap: it does not require an existing owner to act, and
        // it can only ever be run by somebody who already holds the connection
        // string. `grant` still refuses `member` upstream, and revoke is explicit.
        assumeOperator: true,
      });
      if (!outcome.ok) {
        console.error(`${handle}: ${explain(outcome.reason)}`);
        process.exit(1);
      }
      console.log(
        outcome.changed
          ? `@${target.username}: ${ROLE_LABELS[target.role]} → ${ROLE_LABELS[outcome.role]}`
          : `@${target.username} already held ${ROLE_LABELS[outcome.role]}; nothing written.`
      );
      return;
    }

    console.error(USAGE);
    process.exit(2);
  }
}

/** `--as` resolves to the actor's id when the email exists, else null (unknown author). */
async function actorId(db: Parameters<typeof listStaff>[0], email?: string): Promise<string | null> {
  if (!email) return null;
  const { users } = await import("../db/schema");
  const { eq } = await import("drizzle-orm");
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  return row?.id ?? null;
}

function explain(reason: string): string {
  switch (reason) {
    case "no-self-edit":
      return "an account cannot change its own role — even from a shell, so the log always has two parties to a grant";
    case "last-owner":
      return "that account is the only owner; grant another one first";
    case "not-a-staff-role":
      return "use `revoke` to remove a role rather than granting 'member'";
    case "unchanged":
      return "already holds that role";
    case "forbidden":
      return "only an owner may change roles";
    default:
      return reason;
  }
}

void main().catch((err) => {
  console.error((err as Error)?.message ?? String(err));
  process.exit(1);
});
