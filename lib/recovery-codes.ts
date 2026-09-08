import { createHmac, randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { twoStepRecoveryCodes } from "@/db/schema";
import { derivedSecret } from "@/lib/secrets";
import { logger } from "@/lib/log";

/**
 * Two-step recovery codes.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * A second factor with no recovery path is a lockout waiting to happen, and the
 * fix people reach for when that lockout lands is a backdoor: a support flow
 * that clears `user_settings.two_step_hash` after an email reply. Ten single-use
 * codes printed once, kept in a password manager, is the alternative that does
 * not weaken anything: to reset the passcode you must already know a secret that
 * only the account owner has, and each code can only be spent once.
 *
 * ── WHY SHA-256 WITH A PEPPER INSTEAD OF SCRYPT ──────────────────────────────
 * The passcode is a human-typed string, so it is stretched (scrypt) to survive
 * an offline guess. A recovery code is 15 characters drawn from a 31-symbol
 * alphabet — about 73 bits of entropy, chosen by the server, never typed twice.
 * Stretching it would cost ~50 ms per code and, at ten codes per regeneration,
 * half a second of request time for no security benefit: guessing is already
 * out of the question, and the value stored is keyed by
 * `derivedSecret("matchat/recovery-code/v1")`, so a database leak alone — the
 * model this choice defends against — reveals nothing that can be checked
 * offline. The pepper is derived with a purpose tag, like the unlock cookie's
 * signing key, so a signature minted for one purpose cannot be replayed here.
 *
 * The hash is deterministic on purpose: redemption looks a code up *by its hash*
 * (the unique index on `code_hash`), which is what makes verification a single
 * indexed read rather than "fetch every candidate and time-compare them".
 *
 * ── WHY USED CODES ARE MARKED RATHER THAN DELETED ────────────────────────────
 * "That code was already spent" and "that code is not one of yours" get the same
 * answer to the caller — a generic refusal, so a leaked-code list cannot be
 * triaged against the queue — but they are different facts to the account owner,
 * and "3 of your codes have been used" on the settings page is how someone
 * notices that their recovery set is leaking.
 */

/** Symbols that survive being read aloud or copied from a screenshot. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const GROUPS = 3;
const GROUP_LENGTH = 5;
export const RECOVERY_CODE_COUNT = 10;

function pepper(): Buffer {
  return Buffer.from(derivedSecret("matchat/recovery-code/v1"), "hex");
}

/** A code as the server prints it: `XXXXX-XXXXX-XXXXX`. */
function mintCode(): string {
  const bytes = randomBytes(GROUPS * GROUP_LENGTH);
  const chars: string[] = [];
  for (let i = 0; i < GROUPS * GROUP_LENGTH; i += 1) {
    // Rejection-free enough for a 31-symbol alphabet from 8 random bits: the
    // bias is on the last few symbols and the entropy floor is still ~72 bits.
    chars.push(ALPHABET[bytes[i] % ALPHABET.length]);
  }
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g += 1) {
    groups.push(chars.slice(g * GROUP_LENGTH, (g + 1) * GROUP_LENGTH).join(""));
  }
  return groups.join("-");
}

/**
 * Whatever a person pastes into the field, in the form the hash is computed
 * over. Lowercase, spaces, dots and stray dashes are noise; the alphabet has no
 * characters that could be confused with each other, so no other normalisation
 * is needed and none is attempted (an "optimistic" rewrite of a code that fails
 * to match is worse than a clear refusal).
 */
export function normalizeRecoveryCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact.length !== GROUPS * GROUP_LENGTH) return null;
  const out: string[] = [];
  for (const ch of compact) {
    if (!ALPHABET.includes(ch)) return null;
    out.push(ch);
  }
  return `${out.slice(0, GROUP_LENGTH).join("")}-${out
    .slice(GROUP_LENGTH, GROUP_LENGTH * 2)
    .join("")}-${out.slice(GROUP_LENGTH * 2).join("")}`;
}

export function hashRecoveryCode(normalized: string): string {
  return createHmac("sha256", pepper()).update(`recovery:${normalized}`).digest("hex");
}

export type RecoveryCodeStatus = {
  /** Whether two-step is on at all — codes without a passcode guard are noise. */
  twoStepEnabled: boolean;
  total: number;
  unused: number;
  used: number;
};

export async function recoveryCodeStatus(
  db: Db,
  userId: string,
  twoStepEnabled: boolean
): Promise<RecoveryCodeStatus> {
  const rows = await db
    .select({ usedAt: twoStepRecoveryCodes.usedAt })
    .from(twoStepRecoveryCodes)
    .where(eq(twoStepRecoveryCodes.userId, userId));
  const used = rows.filter((r) => r.usedAt !== null).length;
  return { twoStepEnabled, total: rows.length, unused: rows.length - used, used };
}

/**
 * Replace the whole set with `count` fresh codes and return the plaintext once.
 *
 * Replacing rather than topping up is deliberate: a code that has already been
 * shown to someone and never used is still a secret sitting in a screenshot.
 * Regenerating on demand (or on any suspicion) must invalidate *all* the old
 * ones, or "rotate my codes" would only add to the attack surface.
 */
export async function regenerateRecoveryCodes(
  db: Db,
  userId: string,
  count = RECOVERY_CODE_COUNT
): Promise<string[]> {
  await db.delete(twoStepRecoveryCodes).where(eq(twoStepRecoveryCodes.userId, userId));
  const codes = Array.from({ length: count }, mintCode);
  const unique = Array.from(new Set(codes));
  await db.insert(twoStepRecoveryCodes).values(
    unique.map((code) => ({ userId, codeHash: hashRecoveryCode(code) }))
  );
  logger.info("recovery codes regenerated", {
    code: "recovery_codes_regenerated",
    userId,
    "codes.count": unique.length,
  });
  return unique;
}

/** Disabling two-step must not leave live recovery codes behind. */
export async function clearRecoveryCodes(db: Db, userId: string): Promise<number> {
  const rows = await db
    .delete(twoStepRecoveryCodes)
    .where(eq(twoStepRecoveryCodes.userId, userId))
    .returning({ id: twoStepRecoveryCodes.id });
  return rows.length;
}

export type RecoveryOutcome =
  | { ok: true; userId: string; remaining: number }
  | { ok: false; reason: "unknown" | "used" | "malformed" };

/**
 * Spend one code. The caller turns every `ok: false` into the same generic
 * message; the distinction is for the log, where an owner looking for a
 * compromised recovery set needs to know that a code *matched but was already
 * spent*.
 */
export async function redeemRecoveryCode(db: Db, rawCode: string): Promise<RecoveryOutcome> {
  const normalized = normalizeRecoveryCode(rawCode);
  if (!normalized) return { ok: false, reason: "malformed" };
  const hash = hashRecoveryCode(normalized);

  const match = await db
    .select({
      id: twoStepRecoveryCodes.id,
      userId: twoStepRecoveryCodes.userId,
      usedAt: twoStepRecoveryCodes.usedAt,
    })
    .from(twoStepRecoveryCodes)
    .where(eq(twoStepRecoveryCodes.codeHash, hash))
    .limit(1);

  const row = match[0];
  if (!row) {
    logger.warn("recovery code rejected", { code: "recovery_code_rejected", reason: "unknown" });
    return { ok: false, reason: "unknown" };
  }
  if (row.usedAt) {
    logger.warn("recovery code rejected", {
      code: "recovery_code_rejected",
      reason: "already_used",
      userId: row.userId,
    });
    return { ok: false, reason: "used" };
  }

  // Conditional on `used_at is null`, so two redemption requests racing for the
  // same code cannot both succeed: the loser updates zero rows and is refused.
  const spent = await db
    .update(twoStepRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(twoStepRecoveryCodes.id, row.id), isNull(twoStepRecoveryCodes.usedAt)))
    .returning({ id: twoStepRecoveryCodes.id });
  if (spent.length === 0) {
    logger.warn("recovery code rejected", {
      code: "recovery_code_rejected",
      reason: "already_used",
      userId: row.userId,
    });
    return { ok: false, reason: "used" };
  }

  const left = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(twoStepRecoveryCodes)
    .where(and(eq(twoStepRecoveryCodes.userId, row.userId), isNull(twoStepRecoveryCodes.usedAt)));
  const remaining = left[0]?.n ?? 0;
  logger.info("two-step passcode reset with a recovery code", {
    code: "recovery_code_redeemed",
    userId: row.userId,
    "codes.remaining": remaining,
  });
  return { ok: true, userId: row.userId, remaining };
}

/** How many of a user's codes are still unspent — for the settings page. */
export async function countUnusedRecoveryCodes(db: Db, userId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(twoStepRecoveryCodes)
    .where(and(eq(twoStepRecoveryCodes.userId, userId), isNull(twoStepRecoveryCodes.usedAt)));
  return rows[0]?.n ?? 0;
}

/**
 * Revoke a user's codes across a set of ids — used by the account-deletion path,
 * which must not leave rows pointing at a person who no longer exists. (The FK
 * cascades, but the delete route clears them first so a failed later step leaves
 * nothing spendable behind.)
 */
export async function invalidateRecoveryCodesForUsers(db: Db, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await db.delete(twoStepRecoveryCodes).where(inArray(twoStepRecoveryCodes.userId, userIds));
}
