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
 * in: `devEphemeralSecret()` generates 32 random bytes per process. It is
 * unpredictable, it is never written to disk, and it dies with the process, so
 * restarting the dev server invalidates sessions exactly like rotating the
 * secret would. That is the right behaviour locally and the wrong behaviour in
 * production, which is why production never reaches that branch.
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
import { logger } from "@/lib/log";

/** Better Auth requires at least 32 characters; shorter values are rejected. */
export const MIN_SECRET_LENGTH = 32;

/** Env vars consulted, in order. Mirrors Better Auth's own lookup. */
const SECRET_ENV_VARS = ["BETTER_AUTH_SECRET", "AUTH_SECRET"] as const;

const EPHEMERAL_PURPOSE = "matchat/ephemeral-dev-secret";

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
 * Random per-process key for development, test and build only.
 *
 * Cached on globalThis (not a module `const`) for the same reason the realtime
 * bus is: Next.js can evaluate a module more than once in dev, and two copies
 * would mean the session signed by one is rejected by the other.
 */
function devEphemeralSecret(): string {
  const g = globalThis as Record<string, unknown>;
  const existing = g[EPHEMERAL_PURPOSE];
  if (typeof existing === "string" && existing.length >= MIN_SECRET_LENGTH) return existing;
  const generated = randomBytes(32).toString("base64url");
  g[EPHEMERAL_PURPOSE] = generated;
  return generated;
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
          "Locally you can omit it entirely: a random per-process key is generated instead.",
        ].join("\n")
      );
    }
    cached = devEphemeralSecret();
    if (!reported) {
      reported = true;
      logger.warn(
              "no BETTER_AUTH_SECRET set — using a random key that lives only in this process; sessions do not survive a restart (unreachable in production, where the process refuses to start)",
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
  delete (globalThis as Record<string, unknown>)[EPHEMERAL_PURPOSE];
}
