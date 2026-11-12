import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { passkey, getAuthenticatorName } from "@better-auth/passkey";
import type { GenericEndpointContext } from "@better-auth/core";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountIsActive } from "@/lib/moderation";
import { users, sessions, accounts, verifications, passkeys, recoveryBotLinks } from "@/db/schema";
import { authSecret, isBuildPhase } from "@/lib/secrets";
import { publicBaseUrl, sendEmail } from "@/lib/email";
import { currentBotPasswordResetDelivery } from "@/lib/password-reset-delivery";
import { isRecoveryBotProvider, sendRecoveryBotMessage } from "@/lib/recovery-bots";
import {
  RESET_LINK_VALIDITY_MINUTES,
  VERIFICATION_LINK_VALIDITY_HOURS,
  emailChangeVerificationEmail,
  passwordChangedEmail,
  passwordResetEmail,
  verificationEmail,
} from "@/lib/email-templates";
import { logger } from "@/lib/log";
import { readChangeEmailToken } from "@/lib/email-change-token";
import { PREVIEW_DEV_ORIGINS, extraDevOrigins } from "@/lib/dev-origins";
import { ownOrigins } from "@/lib/request-origin";

// ─────────────────────────────────────────────────────────────────────────────
// ID generation — read this before touching db/schema.ts
//
// Better Auth's drizzle adapter hard-codes:
//     supportsUUIDs: config.provider === "pg" ? true : false
//
// Combined with advanced.database.generateId: "uuid", the core adapter factory
// computes `shouldGenerateId = !supportsUUIDs` → false, so Better Auth generates
// NO ids in JavaScript and emits `default` in the INSERT, delegating to Postgres.
//
// Consequence: every table Better Auth writes to MUST be able to supply its own
// primary key. That means one of:
//   • a uuid column with a server default  → uuid().defaultRandom()
//   • a JS-side default                    → text().$defaultFn(() => crypto.randomUUID())
//
// A bare `text("id").primaryKey()` has neither and fails with SQLSTATE 23502
// (null value in column "id" violates not-null constraint). This is what broke
// registration: users/accounts/sessions all insert in sequence, so fixing one
// table only moved the failure to the next. accounts.id, sessions.id and
// verifications.id all carry $defaultFn for this reason.
//
// $defaultFn is JS-side only — it produces no DDL change, so no migration.
//
// Reproduce/verify any change here with:  npx tsx scripts/verify-signup.ts
// ─────────────────────────────────────────────────────────────────────────────

/**
 * There is no fallback signing key. `authSecret()` reads BETTER_AUTH_SECRET
 * (or AUTH_SECRET) and, in production, THROWS when it is absent or shorter
 * than 32 characters — a deploy with no key refuses to serve traffic rather
 * than signing sessions with a value that is public in this repository.
 *
 * Development still needs no configuration: the same function hands out a
 * random per-process key. See lib/secrets.ts for why a committed default here
 * was an authentication bypass rather than a rough edge.
 */
const BETTER_AUTH_SECRET = authSecret();

/**
 * Build the human-facing action page on the same canonical origin that
 * Better Auth uses for API routing and that email templates allow-list.
 */
function appUrl(path: string, params: Record<string, string>): string {
  const qs = new URLSearchParams(params).toString();
  return `${publicBaseUrl()}${path}${qs ? `?${qs}` : ""}`;
}

// Compute base URL safely for Better Auth (critical for Vercel + cookies + trusted origins)
function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  // HTML entity that sometimes sneaks in when copying from dashboards.
  s = s.replace(/&amp;/g, "&");
  // Strip surrounding quotes.
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  // Ensure scheme.
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  // Remove trailing slashes for consistency.
  s = s.replace(/\/+$/, "");
  try {
    new URL(s);
    return s;
  } catch {
    logger.warn("ignoring a malformed TRUSTED_ORIGINS entry", { code: "origin_malformed", entry: s.slice(0, 80) });
    return null;
  }
}

function getBaseURL(): string {
  // Explicit overrides first (the documented way on Vercel).
  const explicit =
    normalizeOrigin(process.env.BETTER_AUTH_URL) ||
    normalizeOrigin(process.env.NEXT_PUBLIC_BETTER_AUTH_URL) ||
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  if (explicit) return explicit;

  // Vercel-provided hosts. VERCEL_PROJECT_PRODUCTION_URL is the production
  // domain (no scheme), VERCEL_URL is the current deployment's domain.
  // VERCEL_BRANCH_URL is also available on preview deployments.
  const vercelProd = normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercelProd) return vercelProd;
  const vercelBranch = normalizeOrigin(process.env.VERCEL_BRANCH_URL);
  if (vercelBranch) return vercelBranch;
  const vercelUrl = normalizeOrigin(process.env.VERCEL_URL);
  if (vercelUrl) return vercelUrl;

  // Fallback (dev)
  return "http://localhost:3000";
}

const baseURL = getBaseURL();

/**
 * Delivery outcome of the LAST reset-email attempt per user, stamped by
 * `sendResetPassword` below and read once by the route that delegated to
 * Better Auth (app/api/auth/request-password-reset/route.ts).
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * Better Auth runs the callback through a "background task" wrapper that
 * swallows exceptions and still answers 200 `{status:true}` — that is exactly
 * how a dead mail provider used to look like a successful reset. The wrapper
 * does await the callback before the endpoint resolves (the repo's e2e tests
 * read the outbox file immediately after the request returns), so the
 * callback can stamp its own outcome here and the route can tell a real
 * delivery from a logged one. Entries are read-once, so the map holds nothing
 * beyond the requests currently in flight.
 */
const resetSendResults = new Map<string, { ok: boolean; provider: string | null }>();

/**
 * Verification resend outcome, read by /api/me/email-verification after its
 * Better Auth call. Better Auth intentionally swallows callback errors, so a
 * 200 from send-verification-email alone does not prove the provider accepted
 * the message.
 */
const verificationSendResults = new Map<string, { ok: boolean; provider: string | null }>();
const MAX_VERIFICATION_SEND_RESULTS = 512;

export function takeVerificationSendResult(userId: string): { ok: boolean; provider: string | null } | undefined {
  const entry = verificationSendResults.get(userId);
  verificationSendResults.delete(userId);
  return entry;
}

function rememberVerificationSendResult(userId: string, result: { ok: boolean; provider: string | null }): void {
  // Sign-up also sends verification email, but does not need to read this
  // result synchronously. Bound the process-local bookkeeping so abandoned
  // sign-ups cannot leave an unbounded map in a warm serverless instance.
  if (verificationSendResults.size >= MAX_VERIFICATION_SEND_RESULTS) {
    const oldest = verificationSendResults.keys().next().value;
    if (oldest) verificationSendResults.delete(oldest);
  }
  verificationSendResults.set(userId, result);
}

/** Read-and-remove the outcome stamped for this user, if any. */
export function takeResetSendResult(userId: string): { ok: boolean; provider: string | null } | undefined {
  const entry = resetSendResults.get(userId);
  resetSendResults.delete(userId);
  return entry;
}

/**
 * Delivery outcome of the LAST email-change verification attempt per user,
 * stamped by `sendVerificationEmail` below when the token it carries is a
 * change-email token, and read once by the wrapper route that delegated to
 * Better Auth (app/api/me/email/route.ts).
 *
 * Same reason as `resetSendResults` above: Better Auth runs the callback through
 * a background-task wrapper that swallows delivery failures and still answers
 * `{status:true}`, so without a stamp the route cannot tell \"the new inbox
 * got its link\" from \"the mail provider is down\". Keyed by user id because
 * one account can only have one change request in flight that matters — a
 * second request supersedes the first, and so does its stamp.
 */
const changeEmailSendResults = new Map<
  string,
  { ok: boolean; provider: string | null; newEmail: string; retryable: boolean }
>();

/** Read-and-remove the change-email outcome stamped for this user, if any. */
export function takeChangeEmailSendResult(
  userId: string
): { ok: boolean; provider: string | null; newEmail: string; retryable: boolean } | undefined {
  const entry = changeEmailSendResults.get(userId);
  changeEmailSendResults.delete(userId);
  return entry;
}

/**
 * The destination address of a change-email verification token, or null for an
 * ordinary verification token.
 *
 * Better Auth funnels BOTH flows through the one `sendVerificationEmail`
 * callback, so this is how the callback tells \"confirm this new account\" from
 * \"move this account to a new address\" and picks the template that describes
 * what the link actually does. The payload is read, not trusted: it only
 * selects copy. Whether the link works is still decided by Better Auth when
 * the token comes back, by verifying the signature this function never sees.
 *
 * The parser itself lives in lib/email-change-token.ts — ONE implementation
 * shared with the redemption wrapper (app/api/auth/[...all]/route.ts) and the
 * browser landing page (components/auth/RecoveryForms.tsx), because three
 * private copies of it once disagreed about lowercasing and required fields.
 */
function changeEmailTarget(token: string): string | null {
  return readChangeEmailToken(token)?.updateTo ?? null;
}

/**
 * The WebAuthn Relying Party id: the registrable-domain suffix of baseURL.
 * `localhost` is the one hostname WebAuthn special-cases for local
 * development; everything else (production domain, Vercel preview host,
 * sandbox tunnel) uses its own hostname, which is exactly the binding a
 * passkey registered on that origin needs to work on it later.
 */
function passkeyRpId(): string {
  try {
    return new URL(baseURL).hostname;
  } catch {
    return "localhost";
  }
}

/**
 * Runs after a passkey registration is cryptographically verified.
 *
 * Two jobs: log the event (a passkey is a credential that outlives the
 * session that made it — the audit trail is owed a line), and default the
 * stored label to the authenticator's model name when the client did not
 * supply one (a client-supplied name always wins, per the plugin).
 */
function onPasskeyRegistered(args: {
  ctx: GenericEndpointContext;
  verification: { registrationInfo?: { aaguid?: string } | null };
}): { name?: string } {
  const aaguid = args.verification.registrationInfo?.aaguid ?? null;
  logger.info("passkey registered", {
    code: "passkey_registered",
    userId: args.ctx.context?.session?.user?.id ?? undefined,
    aaguid,
  });
  return { name: getAuthenticatorName(aaguid ?? undefined) ?? undefined };
}

export const auth = betterAuth({
  baseURL,
  secret: BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: users, session: sessions, account: accounts, verification: verifications, passkey: passkeys },
  }),
  /**
   * Password + email identity.
   *
   * `requireEmailVerification` stays false. Flipping it is the correct end
   * state, but it would immediately lock out every account created before
   * verification emails existed — all of which have `emailVerified = false` —
   * and a lockout is not a security improvement. Verification is therefore
   * issued, required for nothing, and *encouraged* (in-app banner + resend),
   * while an operator can switch this on once accounts have caught up.
   *
   * `revokeSessionsOnPasswordReset` is the one Better Auth defaults to false
   * that must not stay that way: without it, a victim who "fixes" a takeover
   * by resetting their password leaves the attacker's session alive. Same
   * reasoning already applied to password *change* (see
   * app/api/security/password/route.ts).
   */
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    // Better Auth's own default is 1 hour; 15 minutes is the window a reset
    // link actually needs, and it shortens the life of a token sitting in an
    // inbox.
    resetPasswordTokenExpiresIn: RESET_LINK_VALIDITY_MINUTES * 60,
    revokeSessionsOnPasswordReset: true,

    /**
     * The email itself is ours to compose (lib/email-templates.ts); the token
     * and its single-use/expiry bookkeeping stay Better Auth's, in the
     * `verification` table. That split matters: Better Auth generates the token,
     * stores only enough to look it up, and *deletes the row the moment it is
     * redeemed*, so a reset token can never be replayed and never outlives the
     * email that carried it.
     */
    async sendResetPassword({ user, token }) {
      const botDestination = currentBotPasswordResetDelivery();
      if (botDestination?.userId === user.id) {
        const ok = await sendRecoveryBotMessage(
          botDestination.provider,
          botDestination.chatId,
          `MatChat password reset code: ${token}\n\nEnter this code at ${publicBaseUrl()}/reset-password. It expires in ${RESET_LINK_VALIDITY_MINUTES} minutes and works once. If you did not request this, ignore this message.`
        );
        if (!ok) {
          logger.error("password-reset code could not be delivered to the linked recovery bot", undefined, {
            code: "bot_reset_undeliverable",
            provider: botDestination.provider,
          });
        }
        resetSendResults.set(user.id, { ok, provider: botDestination.provider });
        return;
      }

      const link = appUrl("/reset-password", { token });
      // `displayName` is one of our additionalFields, which Better Auth's
      // callback signature does not model — read it defensively.
      const name = user.name ?? (user as { displayName?: string | null }).displayName ?? null;
      const body = passwordResetEmail({ url: link, name });
      const result = await sendEmail({ to: user.email, ...body });
      if (!result.ok) {
        // Log the operator-facing detail (provider, why) — loud, but never at
        // the user's expense: Better Auth already wrapped this callback in its
        // background-task runner, which swallows exceptions and answers 200
        // anyway, so a throw would only add a stack trace to the log. The
        // truth reaches the user through `resetSendResults` above instead:
        // the request-password-reset route answers "nothing was sent" unless
        // it sees a stamped `ok: true`.
        logger.error(
                  "password-reset email could not be delivered; fix the EMAIL_* configuration",
                  undefined,
                  { code: "mail_reset_undeliverable", provider: result.provider ?? "none", reason: result.reason.slice(0, 200) }
                );
      }
      resetSendResults.set(user.id, { ok: result.ok, provider: result.provider });
    },

    /** Security notice after a reset — see passwordChangedEmail. */
    async onPasswordReset({ user }) {
      const body = passwordChangedEmail({ name: user.name ?? null });
      await sendEmail({ to: user.email, ...body });
      const links = await db
        .select({ provider: recoveryBotLinks.provider, chatId: recoveryBotLinks.chatId })
        .from(recoveryBotLinks)
        .where(eq(recoveryBotLinks.userId, user.id));
      await Promise.all(links.map(async (link) => {
        if (isRecoveryBotProvider(link.provider)) {
          await sendRecoveryBotMessage(
            link.provider,
            link.chatId,
            "Your MatChat password was changed. If you did not do this, use another recovery method immediately and unlink this bot from MatChat Security settings."
          );
        }
      }));
    },
  },

  /**
   * Email verification.
   *
   * The token is a signed JWT (HMAC-SHA256 under the app secret) carrying the
   * address and an expiry — Better Auth deliberately does NOT also store it.
   * There is nothing to leak from the database, and a link cannot be revoked
   * early, which is the accepted trade for not holding reusable secrets at
   * rest. Expiry is set generously because inboxes are slow, and it is bounded
   * because a JWT has no other invalidation path.
   *
   * This one callback also carries the email-CHANGE flow: when the token names
   * a destination address (`updateTo`), the mail going out is the link that
   * moves the account, so it gets the template that says exactly that — and
   * its delivery outcome is stamped for the wrapper route, which must not
   * report \"check your new inbox\" when nothing was sent.
   */
  emailVerification: {
    expiresIn: VERIFICATION_LINK_VALIDITY_HOURS * 60 * 60,
    // Sign-up gets a verification email even though sign-in does not require
    // one yet (see requireEmailVerification above).
    sendOnSignUp: true,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    async sendVerificationEmail({ user, token }) {
      const link = appUrl("/verify-email", { token });
      const newEmail = changeEmailTarget(token);
      const body = newEmail
        ? emailChangeVerificationEmail({ url: link, newEmail, name: user.name ?? null })
        : verificationEmail({ url: link, name: user.name ?? null });
      const result = await sendEmail({ to: user.email, ...body });
      rememberVerificationSendResult(user.id, { ok: result.ok, provider: result.provider });
      if (!result.ok) {
        logger.error(
                  "verification email could not be delivered; users can request another from the app",
                  undefined,
                  { code: "mail_verification_undeliverable", provider: result.provider ?? "none" }
                );
      }
      if (newEmail) {
        changeEmailSendResults.set(user.id, {
          ok: result.ok,
          provider: result.provider,
          newEmail,
          // Only meaningful when `ok` is false: false = the provider rejected
          // the deployment's credentials/sender, so the wrapper route tells
          // the user "this needs an administrator" instead of "try again".
          retryable: result.ok ? true : result.retryable,
        });
      }
    },
  },
  // Better Auth's built-in rate limiter is IP-keyed (default ~3 attempts per
  // 10s for sign-in/up) and auto-enables when NODE_ENV=production. That is the
  // wrong tool here: the whole demo/preview rides one shared proxy address, so
  // an IP bucket would lock every user out together. We implement our own
  // account-keyed throttle at app/api/auth/[...all]/route.ts instead
  // (lib/auth-rate-limit.ts), which cannot collide unrelated users. Keep Better
  // Auth's disabled so it doesn't double-limit in production.
  rateLimit: { enabled: false },
  databaseHooks: { session: { create: { before: async (session) => {
    // A database failure is not permission to create a session.
    try { return await accountIsActive(db, session.userId); } catch { return false; }
  } } } },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    /**
     * "Fresh" = this session was created recently. Better Auth's
     * `sensitiveSessionMiddleware` — which guards its own change-password and
     * delete-account endpoints — refuses anything older than this, so the
     * 30-day session above cannot be used to take over an account outright.
     * Without it, `expiresIn` alone means a cookie stolen in month one is
     * still all-powerful in month one.
     *
     * 12 hours: long enough that nobody is nagged for having a normal day,
     * short enough that a stale cookie cannot reach the settings that matter.
     * The app's own destructive routes ask for the current password on top of
     * this (see app/api/security/*), which is stronger than any age check.
     */
    freshAge: 60 * 60 * 12,
    // Cookie cache is intentionally DISABLED. With it on, Better Auth can answer
    // getSession from a signed `session_data` cookie for up to ~5 minutes without
    // checking the database — so a session we delete via "log out everywhere" or
    // per-device sign-out would keep working on the victim device until the cache
    // expired. Disabling it makes every auth check authoritative against the DB,
    // so revocation (Settings → Security) takes effect immediately.
    cookieCache: { enabled: false },
  },
  advanced: {
    // CRITICAL: our users.id is a uuid column. Better Auth's default generateId()
    // produces 32-char alphanumeric strings which are invalid for Postgres uuid.
    // "uuid" makes ids valid — but see the note at the top of this file: it also
    // means the database/Drizzle must supply every primary key.
    database: {
      generateId: "uuid",
    },
    cookiePrefix: "matchat",
    useSecureCookies: process.env.NODE_ENV === "production",
    defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
  },
  plugins: [
    nextCookies(),
    /**
     * WebAuthn passkeys — see docs/PASSKEYS.md.
     *
     * Registration always requires the live session (the plugin default), and
     * the wrapper route in app/api/auth/[...all]/route.ts additionally refuses
     * every passkey-management endpoint (list/add/delete/update) for a session
     * that has not cleared two-step. A passkey therefore cannot be planted on
     * an account by someone holding only a locked or stolen shell.
     *
     * `origin` is deliberately left unset: the plugin then verifies against the
     * browser's own Origin header, which is the only value that stays true
     * across localhost, Vercel previews and sandbox tunnels — same reasoning as
     * `allowedDevOrigins`. The ceremony itself is still bound to `rpID`.
     */
    passkey({
      rpName: "MatChat",
      rpID: passkeyRpId(),
      registration: {
        afterVerification: onPasskeyRegistered,
      },
    }),
  ],
  user: {
    /**
     * Email change, via Better Auth's verified flow — and ONLY via our wrapper.
     *
     * `enabled` turns on the token machinery (a signed link to the NEW address
     * that performs the move when opened, expiring with the verification
     * window above). The raw HTTP endpoint it also opens
     * (`POST /api/auth/change-email`) is refused in
     * app/api/auth/[...all]/route.ts: it asks for nothing but a session, and a
     * stolen cookie must not be enough to move the login — and with it every
     * future password reset — to an attacker's inbox. The only caller is
     * POST /api/me/email, which re-verifies the current password, rate limits
     * per account, and notifies the old address.
     *
     * Two options are deliberately NOT set:
     *   • `sendChangeEmailConfirmation` would require clicking a link in the
     *     OLD inbox before the new address is even mailed. That proves control
     *     of both addresses — and it strands everyone whose reason for changing
     *     is losing the old one. The old address gets a tripwire notice instead
     *     (see emailChangeRequestedEmail), while the change still completes
     *     only after the new address proves itself.
     *   • `updateEmailWithoutVerification` would let an unverified account move
     *     to any address with no proof at all. Unverified accounts go through
     *     the same new-address verification as everyone else.
     */
    changeEmail: {
      enabled: true,
    },
    // These are the public profile/identity columns on the `users` table. They
    // are declared here so Better Auth's model of the user (returned from
    // getSession / the session `user` object) includes them and won't treat
    // them as unknown when reading that row — the custom /api/me route and the
    // profile queries in lib/queries.ts read/write the same columns, so keeping
    // the two definitions in sync prevents a drift where Better Auth's `user`
    // silently lacks fields the rest of the app already stores.
    //
    // Only `username` is required + unique (matches the users.username unique
    // index and is set at registration). The rest are optional identity fields
    // that may be empty until the owner edits their profile.
    additionalFields: {
      username: { type: "string", required: true, unique: true },
      displayName: { type: "string", required: false },
      bio: { type: "string", required: false },
      image: { type: "string", required: false },
      /** A short current-status line shown under a person's name. */
      status: { type: "string", required: false },
      /** Free-text pronouns (e.g. "she/her"), shown as a badge by the name. */
      pronouns: { type: "string", required: false },
      /** A free-text location, e.g. "Helsinki, Finland". */
      location: { type: "string", required: false },
      /** A public website/link. */
      website: { type: "string", required: false },
    },
  },
  // Ensure server errors (including adapter/DB failures) are logged to console
  // so they appear in Vercel runtime logs instead of being swallowed as a
  // generic "Failed to create user".
  logger: {
    level: "error",
  },
  /**
   * Origins allowed to POST to the auth API — the CSRF guard.
   *
   * Two sources, and the second one is the part that used to be missing:
   *
   *   • What the deployment was CONFIGURED with: BETTER_AUTH_URL,
   *     NEXT_PUBLIC_SITE_URL, the VERCEL_* hostnames, the development set
   *     (localhost, loopback, the preview host, MATCHAT_DEV_ORIGINS).
   *   • The origin of the request's own host, per request. A deployment served
   *     from an address nobody listed — a second Vercel alias, a custom domain,
   *     an IP, a reverse proxy — otherwise answered every page but refused every
   *     sign-in and sign-up with `403 Invalid origin`, which is precisely the
   *     "login is broken in the product" report: the form renders, the button
   *     works, and the credential POST is rejected as if it came from a
   *     stranger. See lib/request-origin.ts for why trusting the request's own
   *     host cannot be abused by another site.
   */
  trustedOrigins: async (request) => {
    const urls: string[] = [];
    const own = ownOrigins(request);

    // Explicit
    const explicitOrigins = [
      process.env.BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_SITE_URL,
    ]
      .map((v) => normalizeOrigin(v))
      .filter((v): v is string => !!v);
    urls.push(...explicitOrigins);

    // Vercel — cover production, preview and branch deployments.
    const vercelHosts = [
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_URL,
    ]
      .map((v) => normalizeOrigin(v))
      .filter((v): v is string => !!v);
    urls.push(...vercelHosts);

    // Common Vercel preview suffix fallback: if we only know VERCEL_URL but the
    // project also has a production domain, both are already added above.
    // Also add the raw host without https normalization in case a custom domain
    // was set without scheme (normalizeOrigin already added https variant).

    // Localhost is a *development* origin. It used to be added
    // unconditionally, which in production meant a page served from
    // http://localhost:3000 on the visitor's own machine was a trusted origin
    // for cross-site requests to the real deployment. Local dev needs it; a
    // production deploy never should, and nothing breaks by leaving it out
    // there.
    if (process.env.NODE_ENV !== "production" || isBuildPhase()) {
      urls.push(
        "http://localhost:3000",
        "http://localhost:3001",
        // The e2e suites drive the server as http://127.0.0.1:3000 (docs/ci.yml),
        // and a request whose origin derives from the Host header rather than a
        // browser Origin was refused as "invalid origin" — a dev-only loopback
        // trust, same class as localhost above, and never present in production.
        "http://127.0.0.1:3000",
        "http://127.0.0.1:3001"
      );
      // The preview the sandbox/workspace serves the app from: a per-session
      // host like https://3000-<sandbox-id>.e2b.app. It cannot be listed ahead
      // of time, and it is the origin the browser actually signs in from, so
      // without this the login form is a 403 `Invalid origin` on the one
      // surface a preview exists to demonstrate. Same list next.config.ts gives
      // to allowedDevOrigins — see lib/dev-origins.ts for why it is shared
      // rather than written twice, which is how the two came to disagree.
      urls.push(...PREVIEW_DEV_ORIGINS);
      // Any other tunnel (ngrok, Cloudflare, a LAN address) is opt-in.
      for (const extra of extraDevOrigins()) {
        const origin = normalizeOrigin(extra);
        if (origin) urls.push(origin);
      }
      for (let port = 3000; port <= 3010; port++) {
        if (port !== 3000 && port !== 3001) urls.push(`http://localhost:${port}`);
      }
    }

    // The address this very request was sent to — same-origin, which is never a
    // cross-site request, no matter which address the deployment is served from.
    urls.push(...own);

    // Remove duplicates
    return Array.from(new Set(urls));
  },
});

export type Session = typeof auth.$Infer.Session;
