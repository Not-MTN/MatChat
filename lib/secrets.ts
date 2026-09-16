/**
 * Secret resolution — the single place authentication secrets are read.
 *
 ├── WHY THIS FILE EXISTS ──────────────────────────────────────────────────────┤
 │ lib/auth.ts used to do:                                                      │
 │                                                                              │
 │     const BETTER_AUTH_SECRET =                                               │
 │       process.env.BETTER_AUTH_SECRET ||                                      │
 │       "dev-fallback-secret-64-characters-long-for-better-auth-local-…";     │
 │                                                                              │
 │ and lib/two-step.ts had `|| "matchat-dev-secret"`. Both were committed to    │
 │ the repository, and both were reached SILENTLY in production: a deploy that  │
 │ forgot BETTER_AUTH_SECRET kept booting, and Better Auth then signed every     │
 │ session cookie with a value anyone can read on GitHub. That is not a         │
 │ misconfiguration warning, it is a full authentication bypass — an outsider  │
 │ can mint cookies that pass `getSession` for any account.                     │
 │                                                                              │
 │ The rule this file enforces: a secret is either supplied by the environment  │
 │ or the process refuses to serve traffic. There is no default value anywhere, │
 │ and no fallback string exists in this repository.                           │
 └──────────────────────────────────────────────────────────────────────────────┘
 *
 * Development still works with nothing set, but not because a constant stands
 * in: `devLocalSecret()` generates 32 random bytes and keeps them in
 * `.data/dev-secret` (git-ignored, mode 0600) so the *next* process signs with
 * the same key. That file is what makes a dev session survive a restart, and it
 * is the whole reason this paragraph exists — see the note above
 * `devLocalSecret()` for why a key that dies with the process is a bug report
 * ("closing the site logs me out") rather than a security posture. The key is
 * still random, still per-developer, and still never committed; a tree with no
 * `.data` directory (CI, a fresh clone, a read-only build) simply gets a
 * per-process key, which is the old behaviour.
 *
 * Production never reaches that branch, and that is the security boundary: it
 * is either given a real secret or it refuses to start.
 *
 * Build phase is the one other exception. `next build` runs with
 * NODE_ENV=production and imports this module while prerendering pages; a
 * throw there would make the build require a production secret it has no use
 * for (nothing signs anything during a build). So the *assertion* is skipped
 * during the build phase and the module falls back to an ephemeral secret.
 * `next start` — and every serverless invocation — is not a build phase, and
 * it fails closed.
 */

import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logger } from "@/lib/log";

/** Better Auth requires at least 32 characters; shorter values are rejected. */
export const MIN_SECRET_LENGTH = 32;

/** Env vars consulted, in order. Mirrors Better Auth's own lookup. */
const SECRET_ENV_VARS = ["BETTER_AUTH_SECRET", "AUTH_SECRET"] as const;

const DEV_SECRET_CACHE_KEY = "matchat/dev-secret";

let cached: string | null = null;
let reported = false;

/** True while `next build` is running (no traffic is served, nothing to protect). */
export function isBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

/** True when a real user could be served right now and a weak secret is fatal. */
export function mustHaveRealSecret(): boolean {
  return process.env.NODE_ENV === "production" && !isBuildPhase();
}

function fromEnvironment(): string | null {
  for (const name of SECRET_ENV_VARS) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Where the development key is kept between processes. Git-ignored (/.data/).
 */
const DEV_SECRET_FILE = path.join(".data", "dev-secret");

/**
 * The absolute path of the file above.
 *
 * Exported so `scripts/verify.ts` can prove the key is generated rather than
 * hard-coded (it deletes the file and asserts a *different* key comes back)
 * without writing a second copy of this path that could drift from it.
 */
export function devSecretFile(): string {
  return path.resolve(process.cwd(), DEV_SECRET_FILE);
}

/**
 * The development key from the last process, or a new one written for the next.
 *
 * ── WHY THE FILE EXISTS ─────────────────────────────────────────────────────
 * This function used to hand out 32 random bytes that lived only in memory, so
 * every restart of the dev server (or of a sandbox preview) rotated the signing
 * key underneath a perfectly valid cookie. Better Auth then rejected the
 * signature, `getSession` answered null, and the visitor landed on the login
 * page with no explanation — reported, understandably, as "the cookie is
 * broken". A development-only key is not supposed to rotate: nobody changed it,
 * nobody revoked anything, and the session row in the database was still there.
 *
 * The file is the smallest thing that keeps the key stable across restarts
 * without asking anybody to configure anything. It is:
 *   • random — 32 bytes from the CSPRNG, never a literal in this repository;
 *   • local and git-ignored — it sits in `.data/`, next to the mail outbox and
 *     the demo database, so it cannot be committed by accident;
 *   • owner-only — written with mode 0600;
 *   • development-only — never read or written when NODE_ENV=production (see
 *     `mustHaveRealSecret`), which includes `next build`, so a CI build leaves
 *     nothing behind and a deployed function still fails closed.
 *
 * Everything that goes wrong here (no `.data` directory, a read-only tree, two
 * processes racing) falls back to a per-process key, which is strictly the old
 * behaviour: a session that dies with a restart instead of one that survives it.
 */
function devLocalSecret(): string {
  const generated = randomBytes(32).toString("base64url");
  // Production (including the build phase) never persists: nothing signs
  // anything during a build, and a serverless process has no writable tree it
  // should be trusting for keys. Ephemeral is correct there.
  if (process.env.NODE_ENV === "production") return generated;

  const file = devSecretFile();
  const stored = readDevSecretFile(file);
  if (stored) return stored;
  // Lost a race with another process starting at the same moment? Sign with
  // their key rather than ours, so both halves of the race agree.
  return writeDevSecretFile(file, generated) ? generated : (readDevSecretFile(file) ?? generated);
}

/** The stored key, when the file holds one that is long enough to be usable. */
function readDevSecretFile(file: string): string | null {
  try {
    const value = readFileSync(file, "utf8").trim();
    return value.length >= MIN_SECRET_LENGTH ? value : null;
  } catch {
    return null; // No file yet — the normal first run.
  }
}

/**
 * Store the key for the next process, without ever overwriting somebody else's.
 *
 * `wx` refuses to truncate an existing file, so two processes starting at the
 * same moment cannot end up with two different keys: the loser's write fails
 * and it re-reads the winner's value instead.
 *
 * @returns whether the value was stored (false when the file already existed or
 *          the tree is read-only).
 */
function writeDevSecretFile(file: string, value: string): boolean {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, value, { mode: 0o600, flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

/**
 * The development/test key, cached for this process.
 *
 * Cached on globalThis (not a module `const`) for the same reason the realtime
 * bus is: Next.js can evaluate a module more than once in dev, and two copies
 * would mean the session signed by one is rejected by the other.
 */
function devSecret(): string {
  const g = globalThis as Record<string, unknown>;
  const existing = g[DEV_SECRET_CACHE_KEY];
  if (typeof existing === "string" && existing.length >= MIN_SECRET_LENGTH) return existing;
  const value = devLocalSecret();
  g[DEV_SECRET_CACHE_KEY] = value;
  return value;
}

function describeChars(value: string): string {
  // Deliberately reports nothing derivable about the content: length only, so
  // a log line can never become a partial secret disclosure.
  return `${value.length} characters`;
}

/**
 * The key every authentication signature in the app is derived from.
 *
 * @throws if production has no usable secret. Callers must not catch this: a
 *         server that cannot sign sessions must not serve requests.
 */
export function authSecret(): string {
  if (cached) return cached;

  const raw = fromEnvironment();
  const production = mustHaveRealSecret();

  if (!raw) {
    if (production) {
      throw new Error(
        [
          `[auth] ${SECRET_ENV_VARS.join(" or ")} is not set — refusing to start.`,
          "Sessions, password-reset tokens and two-step cookies are signed with this key,",
          "so there is no safe default to fall back on and no way to serve traffic without it.",
          "Generate one and put it in the deployment's environment (never in a file that is committed):",
          "    openssl rand -base64 48",
          "Locally you can omit it entirely: a random development key is generated and kept in .data/.",
        ].join("\n")
      );
    }
    cached = devSecret();
    if (!reported) {
      reported = true;
      logger.warn(
        `no BETTER_AUTH_SECRET set — using a random development key kept in ${DEV_SECRET_FILE} (git-ignored); sessions survive a restart, and production refuses to start without a real secret`,
        { code: "secret_ephemeral" }
      );
    }
    return cached;
  }

  if (raw.length < MIN_SECRET_LENGTH) {
    const message =
      `[auth] ${SECRET_ENV_VARS[0]} is too short (${describeChars(raw)}); ` +
      `Better Auth requires at least ${MIN_SECRET_LENGTH}.`;
    if (production) {
      throw new Error(`${message} Refusing to start — a short secret is brute-forceable.`);
    }
    if (!reported) {
      reported = true;
      logger.warn("the signing secret is shorter than the production minimum — development continues", { code: "secret_short" });
    }
  }

  if (!reported) {
    reported = true;
    // Presence only, never the value.
    logger.info("signing key loaded from the environment", { code: "secret_loaded", key: describeChars(raw) });
  }
  cached = raw;
  return cached;
}

/**
 * Derive a purpose-specific key from the master secret.
 *
 * The two-step unlock cookie used to be signed with the same bytes as session
 * cookies. Reusing one signing key across two security domains is a habit that
 * eventually pays for itself (a primitive that lets you produce an HMAC under
 * one purpose can often be repurposed for another), so each purpose gets its
 * own derived key and they can never be confused.
 */
export function derivedSecret(purpose: string): string {
  const secret = authSecret();
  if (!purpose || !/^[a-z0-9/._-]+$/.test(purpose)) {
    throw new Error("[secrets] purpose must be a plain slug like 'matchat/two-step-cookie'");
  }
  return createHmac("sha256", secret).update(`derive:${purpose}`).digest("hex");
}

/**
 * Startup assertion used by instrumentation.ts.
 *
 * Throwing from `lib/auth.ts` at import time would surface as a 500 on the
 * first request instead of a refused boot, which is fail-closed but hard to
 * diagnose on a platform that shows you only a generic function error. Running
 * the same check from instrumentation means the server never reports healthy.
 */
export function assertAuthSecretConfigured(): void {
  authSecret();
}

/**
 * Test hook: forget the cached secret so a suite can flip environment values.
 * Production code must never call this.
 */
export function __resetSecretCache(): void {
  cached = null;
  reported = false;
  // Only the in-process copy. The file in .data/ deliberately survives: it is
  // the key the next process is supposed to reuse, so a test that flips the
  // environment (and resets the cache to prove the check ran) must not rotate
  // the development key out from under a dev server that is already running.
  delete (globalThis as Record<string, unknown>)[DEV_SECRET_CACHE_KEY];
}
