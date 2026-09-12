/**
 * The operator bootstrap: turning MATCHAT_OWNER_USERNAMES into an actual owner.
 *
 * ── WHY THIS EXISTS AT ALL ───────────────────────────────────────────────────
 * A role ladder needs a first rung. Before the grant route there was exactly one
 * way to make anybody an admin — `UPDATE users SET platform_role = 'admin'` typed
 * into a database shell — and that stops being an option the moment the app has a
 * role that can hand out roles: the deployment needs an owner before the owner-only
 * route can create one. Chicken, egg.
 *
 * An env var breaks the cycle without opening a door:
 *   • it is not reachable from the internet, so no request, no CSRF and no leaked
 *     session token can produce an owner — only somebody with deploy access;
 *   • it works on Vercel, where there is no shell and no way to run SQL;
 *   • it is idempotent and one-directional: it creates owners, it can never remove
 *     one, so editing the variable cannot lock a deployment out of itself;
 *   • it survives a demote: an owner demoted by a co-owner is *not* restored,
 *     because that would make the env var a resurrection bug (a revoked admin who
 *     asks a friend to redeploy gets their power back). That rule is enforced in
 *     the loop below by asking `platform_grants`, which is the only thing that
 *     remembers a revocation across a boot.
 *
 * That last point is the whole design. The variable means "this handle is the
 * deployment's owner **until an owner says otherwise**", and it applies on the
 * first boot after the row is missing. Every later change belongs to the app, and
 * to `platform_grants`, where it is attributable.
 *
 * ── FAILURES ARE LOUD AND NON-FATAL ─────────────────────────────────────────
 * A mistyped handle is a silent no-op in most bootstrap implementations, and then
 * an operator spends an afternoon wondering why they are not an admin. So a
 * missing handle is an explicit warn naming the variable, and a counter goes up.
 * Nothing here may throw, though: `register()` is awaited before the server takes
 * traffic, and an app that will not boot because of one typo'd username is a worse
 * outcome than an app that boots and says so.
 */
import type { Db } from "@/lib/db";
import { logger, increment } from "@/lib/log";

export const OWNER_USERNAMES_ENV = "MATCHAT_OWNER_USERNAMES";

/** Handles listed in the env var, deduped, @-prefixes tolerated, capped. */
export function parseOwnerUsernames(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const handle = part.trim().replace(/^@+/, "");
    if (!handle) continue;
    if (!out.includes(handle)) out.push(handle);
    if (out.length >= 8) break; // an owner list is a short list; beyond that it is a misconfiguration
  }
  return out;
}

export type BootstrapOutcome = {
  checked: number;
  promoted: string[];
  alreadyOwner: string[];
  /** Handles that are not accounts (yet). Warned about, never invented. */
  unknown: string[];
  /**
   * Handles an owner has already revoked. The variable promotes; it does not
   * resurrect — once the app's own roster says no, the env var defers to it, and
   * the outcome says so rather than looking like a typo.
   */
  revoked: string[];
};

/**
 * Apply the operator bootstrap. Returns what happened so tests (and the CLI in
 * scripts/admin.ts) can assert on it instead of grepping logs.
 */
export async function bootstrapOwners(db: Db): Promise<BootstrapOutcome> {
  const result: BootstrapOutcome = { checked: 0, promoted: [], alreadyOwner: [], unknown: [], revoked: [] };
  const wanted = parseOwnerUsernames(process.env[OWNER_USERNAMES_ENV]);
  if (wanted.length === 0) return result;

  // Imported lazily, and only when there is work to do: db/schema.ts is a module
  // whose evaluation snapshots the demo handle (see instrumentation.ts), so this
  // file must not be the reason a database gets captured before it exists.
  const { setPlatformRole, findByUsername, wasRevoked } = await import("@/lib/permissions");

  for (const handle of wanted) {
    result.checked++;
    try {
      const target = await findByUsername(db, handle);
      if (!target) {
        result.unknown.push(handle);
        logger.warn(
          `MATCHAT_OWNER_USERNAMES lists "@${handle}" but no such account exists — sign up with that username, or fix the variable`,
          { code: "owner_bootstrap_unknown_handle", handle }
        );
        increment("owner_bootstrap.unknown_handle");
        continue;
      }
      if (target.role === "owner") {
        result.alreadyOwner.push(handle);
        continue;
      }

      // ── the one rule that stops this from being a resurrection bug ───────────
      /*
       * "The variable means: this handle is the deployment's owner **until an owner
       * says otherwise**." A revocation IS an owner saying otherwise, and the audit
       * table is where that survives a restart — `users.platform_role` only knows
       * the account is a member now, which is indistinguishable from a handle that
       * was never promoted. Without this check, a demoted owner gets their power
       * back at the next redeploy, which makes the revocation advisory and puts
       * deploy access above the owner who did the revoking. The env var is for the
       * FIRST owner, and for adding staff nobody has ever had to revoke; putting a
       * role back after a deliberate removal belongs in the panel or the CLI, where
       * it names a human author.
       */
      if (await wasRevoked(db, target.id)) {
        result.revoked.push(handle);
        logger.info(
          `MATCHAT_OWNER_USERNAMES lists "@${handle}", whose role an owner revoked — leaving it alone`,
          { code: "owner_bootstrap_revoked", handle }
        );
        increment("owner_bootstrap.revoked");
        continue;
      }

      const outcome = await setPlatformRole(db, {
        actorId: null,
        targetUsername: target.username,
        role: "owner",
        // `assumeOperator`: the bootstrap is the one caller allowed to skip the
        // "actor must already be an owner" check, because it runs precisely when
        // no owner exists yet. It promotes and never demotes.
        action: "bootstrap",
        assumeOperator: true,
        note: "applied from MATCHAT_OWNER_USERNAMES at boot",
      });
      if (outcome.ok && outcome.changed) {
        result.promoted.push(handle);
        logger.info(`bootstrapped @${handle} as platform owner`, { code: "owner_bootstrap_applied" });
        increment("owner_bootstrap.promoted");
      }
    } catch (err) {
      // Tables not migrated yet, a cold Neon connection, a read-only replica: the
      // app must still boot, and the reason must still reach the operator.
      logger.error("owner bootstrap failed; the app is serving without applying it", err, {
        code: "owner_bootstrap_failed",
        handle,
      });
      increment("owner_bootstrap.failed");
    }
  }
  return result;
}
