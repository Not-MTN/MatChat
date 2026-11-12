# Password recovery bots

MatChat can deliver Better Auth's normal reset token to a previously linked private
chat in Telegram or Bale. The bot is an additional recovery route, not a second
password database: tokens are still minted, expired and consumed by Better Auth,
expire after 15 minutes, work once, and reset all other sessions. Email remains
available, and a passkey can sign the user in without their password.

## Configure both bot providers

Create one bot in each service and set these environment variables in Vercel for
the environments you intend to enable. Never commit tokens or paste them into a
chat or issue.

```dotenv
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
TELEGRAM_WEBHOOK_SECRET=

BALE_BOT_TOKEN=
BALE_BOT_USERNAME=
BALE_WEBHOOK_SECRET=

# Canonical HTTPS deployment origin used to register webhook URLs.
RECOVERY_BOT_PUBLIC_URL=https://your-domain.example
```

Use a long random value for each webhook secret (for example,
`openssl rand -hex 32`). Telegram receives its secret using the Bot API's
`secret_token` webhook option and the `X-Telegram-Bot-Api-Secret-Token` header.
Bale's webhook URL carries its separate random secret as a path segment
(`/api/bots/bale/webhook/<secret>`, with `?secret=` also accepted for backwards
compatibility) so proxies or webhook dispatchers cannot strip query parameters.
These webhook secrets are distinct from the bot tokens.

Webhook registration happens automatically in two places:

1. **Production deploys on Vercel** run `scripts/vercel-setup-bots.mjs` during
   `npm run build` (`VERCEL_ENV === "production"` only — preview branches never
   hijack production webhooks), which works even when bot variables are stored as
   Vercel Sensitive environment variables.
2. **Runtime self-healing**: when a signed-in user starts a pairing flow on a
   public `https://` origin, MatChat lazily ensures that provider's webhook is
   registered (cached per serverless instance).

You can also register or verify webhooks manually from any environment that holds
the bot variables:

```bash
npm run bots:setup
```

Bale's official Bot API uses `https://tapi.bale.ai/bot<TOKEN>/<METHOD>` and
supports `setWebhook`, `sendMessage`, and deep links of the form
`https://ble.ir/<username>?start=<parameter>`; Telegram uses its standard Bot
API and `https://t.me/<username>?start=<parameter>`.

## User flow

1. An existing signed-in user opens **Settings → Privacy & security → Recovery
   bots** (or **Settings → Account → Telegram & Bale recovery bots** /
   **Password & sessions → Recovery bots**) and taps **Link**. The pairing code
   expires after 10 minutes and is stored only as a keyed digest.
2. The user opens the bot in a **private chat** and taps **Start** — or, if the
   browser cannot open `t.me` / `ble.ir` directly or the bot chat was already
   started previously, copies `/start <code>` from the pairing card and sends it
   directly to the bot. The webhook atomically claims the single-use challenge
   and binds that provider's private chat ID to the signed-in account, and the
   settings view auto-updates once linked.
3. On **Forgot your password?**, the user chooses Email, Telegram, or Bale. If
   the account has that provider linked, the bot sends the reset code. The user
   pastes it into the reset form and chooses a new password.

The request response intentionally does not reveal whether an email exists or a
bot is linked. If no code arrives, use another configured method. Rate limits
apply to bot reset requests and to reset-token redemption just as they do to
email recovery.
