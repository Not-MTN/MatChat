# Transactional e-mail (verification + password reset)

Two messages are ever sent, and both are on the path back into an account:

* **Confirm your e-mail** — at sign-up.
* **Reset your password** — from the forgot-password form, plus a separate
  "your password changed" notice to the address on file.

No marketing, no digests, and no mail at all when nothing is configured: the app
boots and works, and the flows degrade to a visible "we could not send the
e-mail" instead of pretending to deliver. That refusal is deliberate — a
transactional sender with a silently missing key is how an account recovery
feature ends up not existing in production.

## Provider setup

Pick one. The app resolves it as: `EMAIL_PROVIDER` pins it, otherwise the first
provider whose credentials are present wins, otherwise the local outbox.

### Resend (recommended)

1. Add your sending domain in the Resend dashboard and publish the SPF/DKIM
   records it shows. Verification takes a few minutes.
2. Create an API key (`re_…`).
3. On Vercel: Project → Settings → Environment Variables:

```bash
EMAIL_PROVIDER=resend              # optional: the key alone selects it
RESEND_API_KEY=re_xxx
EMAIL_FROM="MatChat <noreply@matchat.app>"
```

`EMAIL_FROM` must be on a domain you verified at the provider. A mismatch is not
a warning: the provider rejects it, and the user sees "could not send".

### Postmark

```bash
EMAIL_PROVIDER=postmark
POSTMARK_SERVER_TOKEN=xxx
EMAIL_FROM="MatChat <noreply@matchat.app>"
```

Use a confirmed sender signature (or a verified domain). Postmark rejects
anything else outright.

### SendGrid

```bash
EMAIL_PROVIDER=sendgrid
SENDGRID_API_KEY=SG.xxx
EMAIL_FROM="MatChat <noreply@matchat.app>"
```

SendGrid requires *sender identity* verification for the address in `EMAIL_FROM`
(a single verified "from" is not enough the way it is on the other two).

### Gmail

For a small personal or beta deployment with no custom domain, Gmail SMTP is a
free bridge. It is intended for low-volume verification and password-reset mail,
not newsletters or high-volume production traffic.

1. Create a dedicated Gmail account, for example `your-matchat-email@gmail.com`.
2. Turn on **2-Step Verification** for that account.
3. In Google Account → Security → **App passwords**, create a password named
   `MatChat`. Copy the generated 16-character value. Do **not** use the normal
   Google account password.
4. Add these values as deployment secrets (Vercel → Project → Settings →
   Environment Variables); never commit them or paste the app password into
   chat:

```bash
EMAIL_PROVIDER=gmail
GMAIL_USER=your-matchat-email@gmail.com
GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
EMAIL_FROM="MatChat <your-matchat-email@gmail.com>"
EMAIL_REPLY_TO=your-matchat-email@gmail.com
```

Spaces in Google's displayed app password are accepted. `EMAIL_FROM` must be the
same Gmail account or a "Send mail as" alias that was configured in that Gmail
account. Gmail connections use `smtp.gmail.com` over TLS and are awaited before
the request ends, so the reset handler never tries to send a message in the
background after returning its response.

This provider is intentionally optional. A custom domain plus an HTTP provider
such as Resend is the better long-term path for delivery reputation and higher
volume; Gmail may throttle automated senders or place messages in spam.

### Local development, previews and tests: the outbox

```bash
EMAIL_PROVIDER=outbox
EMAIL_DEV_OUTBOX=1                    # required to use it in a production build
EMAIL_OUTBOX_DIR=/tmp/matchat-mail    # default: .data/mail
```

Messages are written as `.eml` files (`<timestamp>-<address>.eml`) containing the
real link, so the whole recovery flow can be exercised without an inbox. `.data/`
is gitignored; a preview deployment that writes mail there leaks nothing that was
not already in the browser.

`EMAIL_DEV_OUTBOX=1` is required outside development on purpose. Without it the
outbox reports itself as unconfigured in production, so a forgotten
`EMAIL_PROVIDER=outbox` on a real deployment cannot quietly swallow every
password-reset link — it says "no transport configured" out loud instead.

`EMAIL_PROVIDER` with an unrecognised value disables sending and logs the reason
rather than falling back to another provider: a typo that silently switches
transport is worse than an obvious failure.

## Links inside the mail

Both links are built from Better Auth's `baseURL`, which resolves in this order:

```
BETTER_AUTH_URL → NEXT_PUBLIC_BETTER_AUTH_URL → NEXT_PUBLIC_SITE_URL
→ VERCEL_PROJECT_PRODUCTION_URL → VERCEL_BRANCH_URL → VERCEL_URL → http://localhost:3000
```

Set `BETTER_AUTH_URL` to the canonical `https://` origin of the deployment. Get
it wrong and the link goes to the wrong host — which in production means nobody
can recover their account, and in CI means the smoke tests fail with 403s
because the Origin check and the base URL disagree.

## What the tokens are

| Token | Where it lives | Lifetime | Reuse |
| --- | --- | --- | --- |
| Password reset | `verification` table (Better Auth) | 15 minutes | Single use — the row is deleted the moment it is spent |
| E-mail verification | Signed in the link itself (HS256 JWT, no row) | 24 hours | Idempotent: re-presenting it can only verify the address it already verified |

The asymmetry is intentional. A reset token grants a session, so it must be
spendable once and its lifetime should be the shortest window in which a person
 realistically clicks a link. A verification token is a claim about an inbox that
only ever confirms that same inbox, so replay is harmless — and making it
single-use would need state for something that has none today.

Both are compared by hash, never stored in a log, and never included in an error
message. `npm run verify:auth` asserts the properties that matter — single-use,
expiry, no enumeration, no password or token in the mail beyond the link, and no
token in the app's own output — against the real handlers with no mocked mailer.

## Verification is issued, not required

`requireEmailVerification` is **false** in `lib/auth.ts`, so signing in never
depends on having clicked the link.

Flipping it is the eventual end state, and it must be a considered migration
rather than a config edit: every account created before verification existed has
`emailVerified = false`, so switching it on locks all of them out of sign-in —
which is not a security improvement, it is an outage with a security-shaped
excuse. The rollout that works: turn on `sendOnSignIn`-style nudges, wait for the
population to catch up (the count is a single query on `users.email_verified`),
then flip it and keep the resend path reachable.

Meanwhile verification is *encouraged*: an in-app banner, a resend button, and
`autoSignInAfterVerification` so clicking the link from a fresh tab logs you in
rather than dumping you on a page that says "verified".

The resend path has one rule worth restating: the address is never taken from the
request. `POST /api/me/email-verification` sends to the address on the *session's*
account, so it cannot be pointed at somebody else's e-mail address, and it is
rate limited (`verificationEmail`: 4 per 10 minutes per address) because every
unlimited "resend" is a free mail-bombing service.

## Rate limits that protect these flows

| Bucket | Limit | Keyed by |
| --- | --- | --- |
| `passwordResetRequest` | 3 per 15 min | address on file |
| `passwordResetIp` | 25 per hour | client IP |
| `passwordResetConfirm` | 6 per 10 min | hash of the token |
| `verificationEmail` | 4 per 10 min | address |
| `signIn` | 8 per 10 min | account |
| `signInIp` | 1200 per hour | client IP |

Both the per-account and the per-IP reset buckets are consumed even when the
address is unknown — otherwise "this bucket filled faster" is an oracle for
which e-mails have accounts, which is the enumeration the endpoint exists to
avoid.

Every one of these fails **closed**: if the counter table cannot be read, the
request is refused with 503. A user retries a minute later; an attacker does not
get an unmetered window.

## Checking a deployment in five minutes

```bash
# 1. In-process, real handlers, outbox transport
npm run verify:auth

# 2. Against the running server (needs the outbox dir shared with it)
BASE=https://your-app EMAIL_OUTBOX_DIR=/tmp/matchat-mail scripts/e2e-recovery.sh
```

The second is the one that catches deployment-shaped breakage: a `BETTER_AUTH_URL`
that points at the wrong host, a proxy stripping the `Origin` header, a cookie
policy that drops the session, a rate limiter firing on a shared NAT. It ends
with `PASS=44 FAIL=0` when the whole path works, and it refuses to run at all if
the outbox directory is missing (a recovery test without a mail transport
measures nothing).

To send one real message by hand while debugging provider credentials, use the
outbox first — then, if the provider is the suspect, the provider's own test key
and:

```bash
curl -sS https://api.resend.com/emails \
  -H "Authorization: Bearer $RESEND_API_KEY" -H "Content-Type: application/json" \
  -d '{"from":"MatChat <noreply@matchat.app>","to":["you@example.com"],"subject":"test","text":"hi"}'
```
