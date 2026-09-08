import webpush from "web-push";
import type { Db } from "@/lib/db";
import { deletePushEndpoint, pushTargetsForChat } from "@/lib/queries";
import { increment } from "@/lib/log";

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

/**
 * The hard ceiling a push service accepts, in bytes.
 *
 * Web Push encrypts the payload into one record, and every major push service
 * (FCM, Mozilla, Apple) rejects a request whose ciphertext exceeds 4096 bytes —
 * with a 4xx, i.e. as though the *subscription* were bad. A long group name or a
 * message that quotes a paragraph was therefore enough to lose the notification
 * entirely, silently, for that user only. Fitting the payload here is what turns
 * "sometimes no notification arrives" into "the notification is a bit shorter".
 */
export const PUSH_PAYLOAD_LIMIT_BYTES = 4096;

/** JSON.stringify + byte length, in one place so the limit is measured the way the
 *  push service measures it (bytes on the wire, not UTF-16 characters). */
function wireBytes(payload: PushPayload): { json: string; bytes: number } {
  const json = JSON.stringify(payload);
  return { json, bytes: Buffer.byteLength(json, "utf8") };
}

/**
 * Shrink a payload until it fits, dropping the least actionable parts first.
 *
 * Order matters: `chatId` and `tag` are what make the notification clickable and
 * collapsible, the title names the conversation, and the body is the only part
 * that is genuinely optional. Trimming is by code point, so cutting cannot split
 * an emoji into mojibake (a surrogate pair left half-written renders as a box
 * on the lock screen).
 */
export function fitPushPayload(payload: PushPayload, limitBytes = PUSH_PAYLOAD_LIMIT_BYTES): string {
  let current = payload;
  let { json, bytes } = wireBytes(current);
  if (bytes <= limitBytes) return json;

  // One informed guess at how much to cut, then a short loop for the cases where
  // escaping (quotes, newlines) costs more than the characters removed.
  const shorten = (text: string, target: number): string => {
    const chars = [...text];
    if (chars.length <= 1) return "";
    const keep = Math.max(0, Math.min(chars.length - 1, target));
    return `${chars.slice(0, keep).join("")}…`;
  };

  for (let guard = 0; guard < 64 && bytes > limitBytes; guard++) {
    const excess = bytes - limitBytes;
    if (current.body.length > 0) {
      current = { ...current, body: shorten(current.body, current.body.length - excess - 1) };
    } else if (current.title.length > 1) {
      // No body left to give: the title has to shrink rather than the message
      // being dropped, because a notification with no title is still a signal
      // that something happened.
      current = { ...current, title: shorten(current.title, current.title.length - excess - 1) };
    } else {
      break;
    }
    ({ json, bytes } = wireBytes(current));
  }
  return bytes <= limitBytes ? json : JSON.stringify({ title: "MatChat", body: "", chatId: payload.chatId, tag: payload.tag });
}

/**
 * What to do about a rejected send. Deliberately not a guess at "was it busy":
 * the three answers have different, permanent consequences.
 *
 *  • `prune` — the subscription is dead. 404/410 mean the push service has
 *    dropped it, and a 400 whose body says the subscription itself is invalid
 *    means the stored keys no longer decrypt on that device. Keeping such a row
 *    means paying for a doomed POST on every single message forever: browsers
 *    never tell us a user cleared their site data, so this is the only garbage
 *    collection there is.
 *  • `retry` — nothing about the subscription was answered (transport error) or
 *    the service is overloaded (429/5xx). The message is still worth telling the
 *    device about.
 *  • `drop` — the service rejected OUR request (403, 413, a 400 that is not
 *    about the subscription). Retrying repeats our own mistake, and pruning would
 *    throw away a working subscription because of one bad payload.
 */
export type PushFailure = "prune" | "retry" | "drop";

export function classifyPushFailure(err: unknown): PushFailure {
  const e = (err ?? {}) as { statusCode?: unknown; data?: unknown };
  const status = typeof e.statusCode === "number" ? e.statusCode : 0;
  if (status === 404 || status === 410) return "prune";
  if (status === 0) return "retry"; // no status at all: the request never completed
  if (status === 429 || status >= 500) return "retry";
  if (status === 400) {
    // web-push hands back the push service's response body as a Buffer, not a
    // string, so a check that only read strings would classify every real
    // "your subscription is invalid" as a payload problem and keep the dead row
    // forever — which is the exact failure this branch exists to prevent.
    const raw = e.data;
    const detail =
      typeof raw === "string"
        ? raw
        : raw instanceof Uint8Array
          ? Buffer.from(raw).toString("utf8")
          : "";
    return /invalid\s*subscription|subscription\b|p256dh|no such endpoint/i.test(detail) ? "prune" : "drop";
  }
  return "drop";
}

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
 * error. Delivery is therefore: fit the payload to what the service will accept,
 * try once, retry once for a failure that says nothing about the subscription,
 * and prune endpoints the service reports as dead — which is the only
 * garbage-collection browsers allow us (they never tell us a user cleared their
 * site data). A lost push is not a lost message: the durable event stream and the
 * in-app notification cover any tab that is open.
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
    const json = fitPushPayload(payload);

    // Gone for good — stop paying to contact it. Counting only a delete that
    // actually happened keeps `pruned` honest when the database is the thing
    // that is failing.
    const forget = async (endpoint: string): Promise<void> => {
      const removed = await deletePushEndpoint(db, endpoint)
        .then(() => true)
        .catch(() => false);
      if (removed) pruned++;
    };

    const sendOnce = (t: { endpoint: string; p256dh: string; auth: string }) =>
      webpush.sendNotification(
        { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
        json,
        // A day, not a week: an offline device should be told about the message
        // when it comes back, but a notification for a message read six days ago
        // is not information, it is noise — and some push services drop
        // long-TTL payloads quietly, which looks identical to "we never sent it".
        { TTL: 60 * 60 * 24 }
      );

    // Fan out concurrently: one slow push service must not delay the others.
    const jobs: Promise<void>[] = [];
    for (const r of recipients) {
      for (const t of r.targets) {
        jobs.push(
          (async () => {
            try {
              await sendOnce(t);
              sent++;
              increment("push.sent");
              return;
            } catch (err) {
              const action = classifyPushFailure(err);
              if (action !== "drop") increment(`push.${action}`);
              if (action === "retry") {
                // ONE immediate retry, no timer and no backoff. This work runs
                // after the API response is already on its way, and a serverless
                // function is frozen the moment it responds — a `setTimeout`
                // retry would simply never fire in production. A transport
                // failure is also exactly the kind that a second attempt fixes.
                try {
                  await sendOnce(t);
                  sent++;
                  return;
                } catch (err2) {
                  if (classifyPushFailure(err2) === "prune") await forget(t.endpoint);
                  // Otherwise: the in-app path already covered an open tab, and a
                  // lost push is not a lost message.
                  return;
                }
              }
              if (action === "prune") await forget(t.endpoint);
            }
          })()
        );
      }
    }
    await Promise.all(jobs);
  } catch {
    // See the docblock: delivery is best-effort by design.
  }

  return { sent, pruned };
}
