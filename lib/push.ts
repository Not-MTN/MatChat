import webpush from "web-push";
import type { Db } from "@/lib/db";
import { deletePushEndpoint, pushTargetsForChat } from "@/lib/queries";
import { describeError, increment, logger } from "@/lib/log";
import { isIP } from "node:net";
import { isPublicAddress, resolvePublicTargets } from "@/lib/link-preview";
import { isQuietNow } from "@/lib/quiet-hours";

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
  kind?: "call" | "reminder";
  messageId?: string;
  expiresAt?: number;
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

/**
 * WHICH ENDPOINT THIS SERVER IS WILLING TO POST TO.
 *
 * A push subscription is a URL the client supplies and the server later sends an
 * authenticated POST to. Left unchecked that is an SSRF primitive handed to every
 * registered user: `https://internal-service/`, `https://169.254.169.254/`, a port
 * scan from the deployment's own IP, and — because the POST carries our VAPID
 * signature — traffic that looks like it came from a legitimate push sender.
 *
 * The legitimate shape is extremely narrow, so it is enforced rather than trusted:
 *   • https only (every browser push service is https);
 *   • port 443 or implicit — nothing real lives elsewhere, and an odd port is what
 *     "point me at your intranet" looks like;
 *   • no credentials in the URL;
 *   • no literal private/loopback/link-local address, and a hostname that has to
 *     resolve to public addresses before we store it.
 *
 * `PUSH_ALLOWED_ENDPOINT_HOSTS` exists for one case: a deployment relaying push
 * through its own service (or a corporate egress that terminates it). Hosts listed
 * there are taken on the operator's word and skip DNS validation, which is the
 * point — an internal relay is *supposed* to be private. It is an explicit
 * allowlist rather than "disable the check", so forgetting to turn a guard back off
 * cannot be the failure mode.
 *
 * The full check runs when a subscription is stored. `pushEndpointAllowedNow` is
 * the synchronous half, re-applied on every send: it costs nothing, and it means a
 * row written before this policy existed (or after an operator edited the table)
 * is never contacted. Such a row is SKIPPED, not pruned — deleting someone's
 * device over our own policy change would destroy data we cannot prove is wrong.
 */
const PUSH_ENDPOINT_HOSTS_ENV = "PUSH_ALLOWED_ENDPOINT_HOSTS";

/** Hostnames the operator declared themselves, lowercased, trailing dot trimmed. */
export function allowedPushHosts(env: Record<string, string | undefined> = process.env): Set<string> {
  return new Set(
    (env[PUSH_ENDPOINT_HOSTS_ENV] ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean)
  );
}

export type PushEndpointVerdict = { ok: true } | { ok: false; reason: string };

/**
 * The half that needs no network. Returns the reason, but the reason is for the log:
 * telling a client "that resolves to your intranet" is a hint about what to try next.
 */
export function checkPushEndpointShape(raw: string, hosts: Set<string> = allowedPushHosts()): PushEndpointVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not https" };
  if (url.username || url.password) return { ok: false, reason: "credentials in the URL" };
  if (/[\s\u0000-\u0020\u007f]/.test(raw)) return { ok: false, reason: "whitespace or control characters" };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: `port ${url.port} is not 443` };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return { ok: false, reason: "no host" };
  if (hosts.has(host)) return { ok: true };
  if (isIP(host)) return isPublicAddress(host) ? { ok: true } : { ok: false, reason: "literal non-public address" };
  const labels = host.split(".").filter(Boolean);
  const tld = labels[labels.length - 1] ?? "";
  if (!tld || labels.length < 2) return { ok: false, reason: "single-label hostname" };
  if (["localhost", "local", "internal", "home", "lan", "test", "invalid"].includes(tld)) {
    return { ok: false, reason: "non-public hostname" };
  }
  return { ok: true };
}

/**
 * Synchronous gate used on the send path. The DNS half is not re-run per recipient:
 * resolution happened when the row was written, and a per-send lookup for every
 * device in every chat would make notification latency depend on a resolver.
 */
export function pushEndpointAllowedNow(raw: string, hosts: Set<string> = allowedPushHosts()): boolean {
  return checkPushEndpointShape(raw, hosts).ok;
}

/**
 * Full gate, used before a subscription is stored: shape, then every DNS answer
 * must be a public address.
 */
export async function assertPushEndpointDeliverable(raw: string): Promise<PushEndpointVerdict> {
  const shape = checkPushEndpointShape(raw);
  if (!shape.ok) return shape;
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (allowedPushHosts().has(host)) return { ok: true };
  if (isIP(host)) return { ok: true }; // already checked against the public ranges
  try {
    await resolvePublicTargets(host);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "hostname does not resolve publicly" };
  }
  return { ok: true };
}

/**
 * Whether this deployment can actually send push.
 *
 * A key pair that is *present* but malformed is worse than a missing one: a
 * truthiness check calls it "enabled", so the browser is handed a public key it
 * can never subscribe with, and `web-push` throws when it is configured with
 * anything that is not a 65-byte P-256 point — synchronously, from inside a
 * fire-and-forget send, where nobody is waiting to catch it. That is not a
 * hypothetical: a copy-paste-truncated key produced an unhandled rejection per
 * message send until this check existed.
 *
 * So both halves are inspected, and an unusable pair disables push exactly the
 * way a missing pair does (see the module docblock: the honest failure mode is
 * "off", never "on and broken"). The difference is that a *malformed* pair is
 * reported once per distinct problem — a deployment should not have to notice
 * that its notifications silently stopped.
 */
export function pushEnabled(): boolean {
  const problem = vapidKeyProblem();
  reportVapidProblem(problem);
  return problem === null;
}

/** Why push is off — `"unconfigured"` (never reported), a specific problem, or `null`. */
function vapidKeyProblem(): string | null {
  // A pair can pass every check here and still be refused by web-push (the point has to
  // lie on the curve, not merely be 65 bytes). When that happens the answer is latched:
  // from then on this process says "push is off", so the subscribe route stops handing
  // the browser a key that cannot sign anything.
  if (rejectedReason !== null) return rejectedReason;
  const pub = publicKey();
  const priv = privateKey();
  if (!pub || !priv) return "unconfigured";
  const pubBytes = Buffer.from(pub, "base64url").length;
  if (pubBytes !== 65) {
    return `VAPID_PUBLIC_KEY decodes to ${pubBytes} bytes; a VAPID public key is a 65-byte base64url P-256 point`;
  }
  const privBytes = Buffer.from(priv, "base64url").length;
  if (privBytes !== 32) {
    return `VAPID_PRIVATE_KEY decodes to ${privBytes} bytes; expected 32`;
  }
  return null;
}

/**
 * One line per distinct problem, not per call: `pushEnabled()` runs on every
 * subscribe request and every send, and a log that repeats the same warning at
 * message rate is a log nobody reads.
 */
let rejectedReason: string | null = null;
let reportedProblem: string | null = null;
function reportVapidProblem(problem: string | null): void {
  if (problem === null || problem === "unconfigured" || problem === reportedProblem) return;
  reportedProblem = problem;
  logger.error("VAPID keys are set but unusable — push is disabled", {
    code: "vapid_key_unusable",
    problem,
  });
  increment("push.key_unusable");
}

/** The key the browser needs to create a subscription. Null when disabled. */
export function pushPublicKey(): string | null {
  return pushEnabled() ? publicKey() : null;
}

let configured = false;

/**
 * Hand the keys to `web-push`. Returns whether sending may proceed.
 *
 * `web-push` validates the key itself, so it can reject a pair that passed the
 * length check above (a valid length is necessary, not sufficient: the point has
 * to lie on the curve). When it does, push is treated as unusable for the rest of
 * the process — the alternative is a throw per message, and `pushNewMessage`
 * promises never to throw.
 */
function configure(): boolean {
  if (configured) return true;
  const pub = publicKey();
  const priv = privateKey();
  if (!pub || !priv) return false;
  const problem = vapidKeyProblem();
  if (problem !== null) {
    reportVapidProblem(problem);
    return false; // "unconfigured" lands here too; the caller's own gate already said so
  }
  try {
    // A mailto: or https: subject is required by the VAPID spec so a push service
    // can contact the operator about a misbehaving sender.
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@matchat.app", pub, priv);
  } catch (err) {
    configured = false;
    rejectedReason = `rejected by web-push: ${describeError(err)}`;
    reportVapidProblem(rejectedReason);
    return false;
  }
  configured = true;
  return true;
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
    /** Internal call fan-out targets only the signalled recipient. */
    callRecipientId?: string;
    callExpiresAt?: number;
  }
): Promise<{ sent: number; pruned: number }> {
  if (!pushEnabled()) return { sent: 0, pruned: 0 };
  if (!configure()) return { sent: 0, pruned: 0 };

  let sent = 0;
  let pruned = 0;

  try {
    const recipients = await pushTargetsForChat(
      db,
      args.chatId,
      args.senderId,
      args.mentionedUserIds ?? []
    );
    const eligibleRecipients = args.callRecipientId
      ? recipients.filter((recipient) => recipient.userId === args.callRecipientId)
      : recipients;
    if (eligibleRecipients.length === 0) return { sent: 0, pruned: 0 };

    const payload: PushPayload = {
      title: args.title,
      body: args.body,
      chatId: args.chatId,
      tag: `${args.callRecipientId ? "call" : "chat"}:${args.chatId}`,
      ...(args.callRecipientId ? { kind: "call" as const, expiresAt: args.callExpiresAt } : {}),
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
        { TTL: args.callRecipientId ? 30 : 60 * 60 * 24, timeout: 5000 }
      );

    // Fan out concurrently: one slow push service must not delay the others.
    const jobs: Promise<void>[] = [];
    // One instant for the whole fan-out: evaluating quiet hours per device would
    // let a user with three subscriptions be notified at 23:59, 00:01 and 00:01
    // and would make the rule depend on how long the earlier sends took.
    const sentAt = new Date();
    for (const r of eligibleRecipients) {
      // Quiet hours, decided here rather than in the client — see
      // lib/quiet-hours.ts for why a client-side "do not disturb" is a hidden
      // inbox and not a quiet phone. No exception for @mentions: a window that
      // message content can open is a window the sender controls.
      if (isQuietNow(r.quietHours, sentAt)) {
        increment("push.quiet_hours");
        continue;
      }
      for (const t of r.targets) {
        if (!pushEndpointAllowedNow(t.endpoint)) {
          increment("push.endpoint_refused");
          continue;
        }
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

/** Push a user's own reminder, without message text. Membership is rechecked by
 * the job; notification settings, DND, quiet hours and endpoint safety still apply. */
export async function pushReminder(db: Db, userId: string, chatId: string, messageId: string, reminderId: string): Promise<void> {
  if (!pushEnabled() || !configure()) return;
  try {
    const { and, eq, isNull, ne, or } = await import("drizzle-orm");
    const { pushSubscriptions, userSettings, users, chatParticipants } = await import("@/db/schema");
    const rows = await db.select({ endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth, quietHours: userSettings.quietHours })
      .from(pushSubscriptions).innerJoin(users, eq(users.id, pushSubscriptions.userId))
      .innerJoin(chatParticipants, and(eq(chatParticipants.userId, users.id), eq(chatParticipants.chatId, chatId)))
      .leftJoin(userSettings, eq(userSettings.userId, users.id))
      .where(and(eq(users.id, userId), eq(users.accountStatus, "active"), ne(users.presenceStatus, "dnd"),
        or(eq(userSettings.notificationsEnabled, true), isNull(userSettings.notificationsEnabled))));
    const payload = fitPushPayload({ title: "Message reminder", body: "Open the message you saved for later.", chatId,
      messageId, tag: `reminder:${reminderId}`, kind: "reminder" });
    await Promise.all(rows.map(async (target) => {
      if (isQuietNow(target.quietHours, new Date()) || !pushEndpointAllowedNow(target.endpoint)) return;
      try {
        await webpush.sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, { TTL: 86400, timeout: 5000 });
      } catch (err) {
        if (classifyPushFailure(err) === "prune") await deletePushEndpoint(db, target.endpoint).catch(() => {});
      }
    }));
  } catch { /* Best effort; the durable reminder remains visible in the app. */ }
}
