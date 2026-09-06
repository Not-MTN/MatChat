import webpush from "web-push";
import type { Db } from "@/lib/db";
import { deletePushEndpoint, pushTargetsForChat } from "@/lib/queries";

/**
 * Web Push delivery.
 *
 * CREDENTIALS ARE NEVER INVENTED. Push requires a VAPID key pair, which
 * identifies this server to the push services (FCM/Mozilla/Apple). If the env
 * vars are absent — local dev, preview, any deploy where the operator has not
 * generated them — push is simply DISABLED: `pushEnabled()` returns false, the
 * client is told not to offer the toggle, and nothing anywhere throws. That is
 * the honest failure mode, and it keeps the app free of a settings switch that
 * silently does nothing.
 *
 * Generate a pair with:  npx web-push generate-vapid-keys
 * then set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT.
 */

/** Payload delivered to the service worker. Deliberately small. */
export type PushPayload = {
  title: string;
  body: string;
  chatId: string;
  /** Tag lets the SW collapse repeat notifications from one chat. */
  tag: string;
};

function publicKey(): string | null {
  // NEXT_PUBLIC_ variant is what the browser needs; accept either name so the
  // operator only has to set one pair.
  return process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null;
}

function privateKey(): string | null {
  return process.env.VAPID_PRIVATE_KEY || null;
}

/** Whether this deployment can actually send push. */
export function pushEnabled(): boolean {
  return !!publicKey() && !!privateKey();
}

/** The key the browser needs to create a subscription. Null when disabled. */
export function pushPublicKey(): string | null {
  return pushEnabled() ? publicKey() : null;
}

let configured = false;
function configure() {
  if (configured) return;
  const pub = publicKey();
  const priv = privateKey();
  if (!pub || !priv) return;
  // A mailto: or https: subject is required by the VAPID spec so a push service
  // can contact the operator about a misbehaving sender.
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@matchat.app", pub, priv);
  configured = true;
}

/**
 * Push a new-message notification to every eligible device.
 *
 * Policy (mute, notifications-off, blocking, never-the-sender) is resolved in
 * pushTargetsForChat, i.e. in SQL, so it cannot be bypassed by calling this
 * with the wrong arguments.
 *
 * Never throws. Sending happens on the tail of a user's send request, and a
 * push service being slow or down must not turn a delivered message into an
 * error. Endpoints the service reports as dead (404/410) are pruned, which is
 * how subscriptions are garbage-collected — browsers do not tell us when a user
 * clears their site data.
 */
export async function pushNewMessage(
  db: Db,
  args: {
    chatId: string;
    senderId: string;
    title: string;
    body: string;
    /** Ids of people @mentioned, who are notified even in a muted chat. */
    mentionedUserIds?: string[];
  }
): Promise<{ sent: number; pruned: number }> {
  if (!pushEnabled()) return { sent: 0, pruned: 0 };
  configure();

  let sent = 0;
  let pruned = 0;

  try {
    const recipients = await pushTargetsForChat(
      db,
      args.chatId,
      args.senderId,
      args.mentionedUserIds ?? []
    );
    if (recipients.length === 0) return { sent: 0, pruned: 0 };

    const payload: PushPayload = {
      title: args.title,
      body: args.body,
      chatId: args.chatId,
      tag: `chat:${args.chatId}`,
    };
    const json = JSON.stringify(payload);

    // Fan out concurrently: one slow push service must not delay the others.
    const jobs: Promise<void>[] = [];
    for (const r of recipients) {
      for (const t of r.targets) {
        jobs.push(
          webpush
            .sendNotification(
              { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
              json,
              { TTL: 60 * 60 * 24 }
            )
            .then(() => {
              sent++;
            })
            .catch(async (err: unknown) => {
              const status = (err as { statusCode?: number })?.statusCode;
              if (status === 404 || status === 410) {
                // Gone for good — stop paying to contact it.
                await deletePushEndpoint(db, t.endpoint).catch(() => {});
                pruned++;
              }
              // Any other failure is transient; the SSE stream and the in-app
              // notification already cover an open tab.
            })
        );
      }
    }
    await Promise.all(jobs);
  } catch {
    // See the docblock: delivery is best-effort by design.
  }

  return { sent, pruned };
}
