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
Bale's current public webhook reference does not specify that header, so its
webhook URL carries the separate random secret as a query parameter. These
webhook secrets are distinct from the bot tokens.

After deployment, register webhook URLs once:

```bash
npm run bots:setup
```

Run it in an environment that has the bot variables and can reach the HTTPS
production URL. The command reports which configured webhooks registered; it
never prints tokens or secret values. Re-run it after changing a webhook URL or
secret. Bale's official Bot API uses `https://tapi.bale.ai/bot<TOKEN>/<METHOD>`
and supports `setWebhook`, `sendMessage`, and deep links of the form
`https://ble.ir/<username>?start=<parameter>`; Telegram uses its standard Bot
API and `https://t.me/<username>?start=<parameter>`.

## User flow

1. The user signs in, opens **Settings → Security → Recovery bots**, and starts
   a pairing link for the provider. The pairing code expires after 10 minutes
   and is stored only as a keyed digest.
2. The user opens the bot in a **private chat** and taps Start. The webhook binds
   that provider's private chat ID to the signed-in account. A provider chat can
   be linked to only one MatChat account, and each account can link one bot per
   provider. Unlinking requires an authenticated, unlocked MatChat session.
3. On **Forgot your password?**, the user chooses Email, Telegram, or Bale. If
   the account has that provider linked, the bot sends the reset code. The user
   pastes it into the reset form and chooses a new password.

The request response intentionally does not reveal whether an email exists or a
bot is linked. If no code arrives, use another configured method. Rate limits
apply to bot reset requests and to reset-token redemption just as they do to
email recovery.
