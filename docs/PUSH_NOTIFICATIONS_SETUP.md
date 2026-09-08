# Push notifications setup

MatChat notifies people in three layers. The first two need no configuration at
all; only the third needs keys.

| Layer | Works when | Needs setup |
| --- | --- | --- |
| Unread badge in the tab title + favicon | always | no |
| Desktop notification while a tab is open | browser permission granted | no |
| Web Push (app closed) | VAPID keys configured | **yes** |

If you do nothing, the first two layers still work and the "Background
notifications" switch is **hidden** rather than shown as a control that cannot
function.

## If push is silent

Nothing here is retried into existence. `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are
checked when the app boots into every use: absent keys mean push is **off** and nobody is
told, because that is the ordinary state of a fresh deployment. Keys that are *present but
malformed* — a truncated copy-paste, a key with padding, a base64 (not base64url) variant —
also mean off, but they are **logged once** as `vapid_key_unusable` with the byte count that
is wrong and nothing else, and counted as `push.key_unusable` (`/api/health` diagnostics).

That distinction exists because of a real deployment: a truncated public key used to leave
`pushEnabled()` answering "yes", so the browser was handed a key it could never subscribe
with and `web-push` threw while being configured — once per message send, as an unhandled
rejection in the log. Now a bad key is a broken *deployment*, and it is reported as one.

## Enabling Web Push

Generate a VAPID key pair:

```bash
npx web-push generate-vapid-keys
```

Set three environment variables:

```bash
VAPID_PUBLIC_KEY=B…      # handed to browsers; public by design
VAPID_PRIVATE_KEY=…      # secret — server only, never sent to a client
VAPID_SUBJECT=mailto:you@example.com
```

`VAPID_SUBJECT` must be a `mailto:` or `https:` URL. Push services require a way
to contact the operator of a sender that misbehaves.

Restart the app. `GET /api/push/subscribe` will report `{"enabled": true}` and
the settings toggle appears.

> Rotating `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` invalidates every existing
> subscription: it was minted against the old key, so the push service will refuse
> it forever. **You do not have to tell anyone to re-enable the toggle** — the app
> compares each stored subscription's key with the configured one on the next load
> and re-subscribes the mismatched browsers itself. Do rotate anyway only when you
> have to: a rotation also means every notification between the rotation and that
> user's next page load is lost.
>
> Rows for endpoints the push service reports as dead are pruned automatically (see
> below), which is the only garbage collection browsers allow us.

## What gets sent

Only a title and a one-line preview, the same text already shown in the chat
list. Notification payloads are encrypted (`aes128gcm`) for the destination
browser; a push service cannot read them.

## Who gets notified

Resolved entirely in SQL (`pushTargetsForChat` in `lib/queries.ts`), so it cannot
be bypassed by a crafted request. A device is notified only when **all** hold:

- the recipient is a participant of the chat,
- the recipient is not the sender,
- the recipient has notifications enabled (`user_settings.notifications_enabled`),
- the recipient has **not muted that chat** (`chat_participants.is_muted`),
- neither party has blocked the other.

The in-tab path additionally stays silent for the conversation you are currently
reading in a focused tab.

## What happens when a push fails

Push is the one delivery path with no fallback: if the POST to a push service
does not land, that device hears nothing until the app is opened again. So the
policy is written down here, and tested in `verify.ts` §28.

1. **Fit first.** Web Push payloads are encrypted into a single record and every
   push service rejects more than **4096 bytes** — with a 400, i.e. looking like a
   bad subscription. `fitPushPayload` shortens the *body* first (an ellipsis),
   then the title, and never cuts an emoji in half (byte-counted, code-point
   trimmed). A notification that says "New message…" is a notification; a rejected
   one is a message that appears to have never happened.
2. **Then classify.** `classifyPushFailure` answers one of three things, because
   the three have permanently different consequences:
   * `prune` — 404/410, or a 400 whose body says the subscription is invalid
     (including as the `Buffer` that `web-push` actually hands back). The row is
     deleted: the device cannot receive anything, and keeping it means paying for
     a doomed POST on every future message forever.
   * `retry` — no status at all (transport), 429, or 5xx. One **immediate** second
     attempt, no timer: this work happens after the API has already responded, and
     a serverless function is frozen the moment it does, so a delayed retry would
     never fire.
   * `drop` — 403, 413, a 400 that is not about the subscription. Retrying repeats
     our own mistake, and pruning would throw away a working subscription.
3. **TTL is one day.** An offline device is told when it comes back; a device
   offline for a week is not sent a stale notification (and some services discard
   long-TTL payloads silently, which looks exactly like "we never sent it").
4. **Nothing here can fail the send.** `pushNewMessage` never throws: the sender's
   message is already stored and delivered, and a push service being down is not
   their problem. `npm run verify` asserts a send with push disabled is a no-op
   rather than an error.

**And once per load, the app repairs its own registration**
(`syncPushRegistration`, called by the authenticated shell). The classic silent
breakage is the other direction: a browser data clear or a push-service reset makes
the service answer 410, the row is pruned, and the user's toggle still says "on"
while the server has nothing to send to. The re-registration POST is idempotent,
creates no subscription, installs no service worker and never prompts — it only
maintains what the user already granted.

## Which endpoints this server will POST to

A push subscription is a URL the **browser** hands us, and the server later sends an
authenticated POST to it. Unchecked, that is an SSRF primitive for every registered
account: `https://169.254.169.254/`, an internal admin panel, a port scan from the
deployment's own IP — and because the request carries our VAPID signature, it looks
like legitimate push traffic to whatever is listening.

So an endpoint is validated twice ([`lib/push.ts`](../lib/push.ts)):

| when | what is checked | cost |
| --- | --- | --- |
| before a subscription is stored | `https` only · port 443 or implicit · no credentials in the URL · no whitespace or control characters · not a literal private/loopback/link-local/carrier-NAT/multicast address · **and a hostname must resolve entirely to public addresses** | one DNS lookup per registration |
| on every send (cheap, synchronous) | the same shape rules, without DNS | nothing |

A stored row that fails the shape check at send time is **skipped, not pruned** —
deleting someone's device over a policy we changed would destroy data we cannot prove
is wrong. Those skips are counted as `push.endpoint_refused` and visible in the
diagnostics half of `/api/health` (see
[`OBSERVABILITY.md`](OBSERVABILITY.md) for the token).

### Relaying push through your own service

If you terminate push behind an internal relay, its hostname will not resolve
publicly — list it and it is taken on your word:

```bash
PUSH_ALLOWED_ENDPOINT_HOSTS=push-relay.internal.example.com
```

An allowlist rather than "turn the check off": the shape rules (https, port 443, no
credentials) still apply, so the override widens *which hosts*, not *what may be
tried*. Names are compared lowercased and trailing-dot-insensitive; a blank value
means no override at all.

## Deliberately not done

**Push is not suppressed because a tab is open.** It would be easy, and wrong: a
laptop with the app in a background tab keeps a live connection for hours, and
those users would stop receiving notifications on their phone and their lock
screen. The in-app and push paths are both driven by the same policy in SQL
(`pushTargetsForChat`: mute, notifications-off, blocking, never-the-sender), and
the noise limit is the notification `tag` — repeats from one chat collapse into
one entry rather than twenty.

## Files

- `lib/push.ts` — server sender, VAPID config, dead-endpoint pruning.
- `lib/notifications.ts` — browser permission, subscribe/unsubscribe.
- `lib/use-notifications.ts` — unread badge + in-tab notification rules.
- `public/sw.js` — service worker; receives pushes and focuses the app on click.
- `app/api/push/subscribe/route.ts` — GET config, POST subscribe, DELETE unsubscribe.
- `db/migrations/0011_push_subscriptions.sql` — the `push_subscriptions` table.

## iOS

Safari delivers Web Push only to sites installed to the home screen ("Add to
Home Screen"). That is why `public/manifest.webmanifest` exists and is linked
from `app/layout.tsx`.
