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

> Rotating `VAPID_PRIVATE_KEY` invalidates every existing subscription — browsers
> must re-subscribe. Rows for dead endpoints are pruned automatically the next
> time a push to them is rejected.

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
