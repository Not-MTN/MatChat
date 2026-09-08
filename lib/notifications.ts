"use client";

/**
 * Browser notifications — the client half of Phase 3.
 *
 * Two delivery paths, one policy:
 *
 *   • TAB OPEN  → the Phase 2 SSE stream already tells us a chat changed, so we
 *     raise the notification locally. No round trip to a push service, and it
 *     works even when Web Push is unconfigured.
 *   • TAB CLOSED → Web Push wakes the service worker (public/sw.js), which shows
 *     the notification itself. Requires VAPID keys; when they are absent the
 *     subscribe control is hidden rather than shown as a dead switch.
 *
 * The rule that keeps this from being annoying: never notify for the
 * conversation the user is currently looking at in a focused tab. Mute and the
 * global notifications-off flag are enforced SERVER-side (see
 * pushTargetsForChat) so they hold for push too, and mirrored here for the
 * in-tab path.
 */

/** Browser support for the local (in-tab) notification path. */
export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

/** Browser support for the background push path. */
export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    notificationsSupported()
  );
}

export type PermissionState = "granted" | "denied" | "default" | "unsupported";

export function permissionState(): PermissionState {
  if (!notificationsSupported()) return "unsupported";
  return Notification.permission as PermissionState;
}

/**
 * Ask for permission.
 *
 * Must be called from a user gesture — browsers ignore (and Chrome penalises)
 * permission prompts fired on page load, which is why nothing here runs
 * automatically and the settings toggle is the only caller.
 */
export async function requestPermission(): Promise<PermissionState> {
  if (!notificationsSupported()) return "unsupported";
  try {
    return (await Notification.requestPermission()) as PermissionState;
  } catch {
    return "denied";
  }
}

/** VAPID keys are base64url; PushManager wants raw bytes. */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registerWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js");
  } catch {
    return null;
  }
}

/**
 * Subscribe this browser to Web Push and store the subscription server-side.
 *
 * Returns false (never throws) when push is unconfigured, unsupported, or the
 * user declined — every caller treats that as "leave the toggle off".
 */
export async function enablePush(): Promise<boolean> {
  if (!pushSupported()) return false;

  const config = await fetch("/api/push/subscribe")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!config?.enabled || !config.publicKey) return false;

  if ((await requestPermission()) !== "granted") return false;

  const reg = await registerWorker();
  if (!reg) return false;

  try {
    // Reuse an existing subscription when present: re-subscribing with the same
    // key returns the same endpoint anyway, and this avoids a needless
    // round trip to the push service.
    // Reuse an existing subscription when it belongs to THIS server's VAPID key:
    // re-subscribing with the same key returns the same endpoint anyway. A
    // mismatch is a rotation (or another environment's key on the same origin),
    // and reusing it would hand the server a subscription that can never be
    // delivered to — the toggle would read "on" while every send failed.
    const reusable = (await reg.pushManager.getSubscription()) ?? null;
    const sub =
      reusable && pushKeysMatch(reusable.options?.applicationServerKey, config.publicKey)
        ? reusable
        : await reg.pushManager.subscribe({
        // Required by every current browser: we may only push messages the user
        // will actually see.
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey) as BufferSource,
      });

    const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;

    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Raw bytes of a VAPID application server key, however a browser chose to hand it
 * back.
 *
 * `subscription.options.applicationServerKey` is an ArrayBuffer per spec, but
 * some engines expose the base64 form they were given, and a comparison that only
 * understood one of the two would report "different key" for every subscription
 * in that browser — and then re-subscribe on every load, forever.
 */
function keyBytes(key: unknown): Uint8Array | null {
  if (key == null) return null;
  if (key instanceof Uint8Array) return key;
  if (key instanceof ArrayBuffer) return new Uint8Array(key);
  if (typeof key === "string") {
    try {
      return urlBase64ToUint8Array(key);
    } catch {
      return null;
    }
  }
  return null;
}

/** Whether a stored subscription was minted for the key this server signs with. */
export function pushKeysMatch(stored: unknown, configuredPublicKey: string | null | undefined): boolean {
  if (!configuredPublicKey) return false;
  const a = keyBytes(stored);
  const b = keyBytes(configuredPublicKey);
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Re-register an existing browser subscription with the server, once per load.
 *
 * WHY THIS EXISTS — the server prunes an endpoint as soon as a push service
 * reports it gone (404/410), which is exactly what a browser data clear or a
 * push-service reset looks like from out here. The local subscription can
 * survive that, and then the settings toggle still reads "on" while the server
 * has nothing to send to: notifications stay broken until the user flips the
 * switch off and on again. One idempotent POST per session closes the gap.
 *
 * It also repairs the other half of that story: a subscription minted under a
 * DIFFERENT VAPID public key — which is what a key rotation leaves behind, and
 * which every push service will reject forever. Re-subscribing with the current
 * key is the only fix; no retry can help a browser that never had the new one.
 *
 * Nothing here prompts for permission, registers a worker, or creates a
 * subscription. It only maintains one the user already granted, so it is safe to
 * run on every load of the app shell.
 */
export async function syncPushRegistration(): Promise<"synced" | "none" | "disabled" | "error"> {
  if (!pushSupported()) return "none";
  try {
    if (Notification.permission !== "granted") return "none";

    const config = await fetch("/api/push/subscribe")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!config?.enabled || !config.publicKey) return "disabled";

    const reg = await navigator.serviceWorker.getRegistration();
    const existing = await reg?.pushManager.getSubscription();
    if (!existing) return "none";

    let sub = existing;
    if (!pushKeysMatch(sub.options?.applicationServerKey, config.publicKey)) {
      await sub.unsubscribe().catch(() => {});
      const fresh = await reg!.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey) as BufferSource,
      });
      if (!fresh) return "error";
      sub = fresh;
    }

    const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return "error";

    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
      // A registration is state, not a page view: never let a cache answer it,
      // and never let a failure look like success.
      cache: "no-store",
    });
    return res.ok ? "synced" : "error";
  } catch {
    // Best effort: an unreachable server must not turn app start into an error,
    // and the next load tries again.
    return "error";
  }
}

/** Unsubscribe this browser and forget it server-side. */
export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    const endpoint = sub.endpoint;
    // Unsubscribe locally first so the browser stops accepting pushes even if
    // the network call below fails.
    await sub.unsubscribe().catch(() => {});
    await fetch("/api/push/subscribe", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    }).catch(() => {});
  } catch {
    // Nothing to clean up.
  }
}

/** Whether this browser currently holds a push subscription. */
export async function isPushSubscribed(): Promise<boolean> {
  if (!pushSupported()) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return !!(await reg?.pushManager.getSubscription());
  } catch {
    return false;
  }
}

/**
 * Show a notification for a message that arrived while a tab is open.
 *
 * Routed through the service worker registration when there is one, because
 * `new Notification()` is deprecated on mobile Chrome and throws there.
 */
export async function showLocalNotification(opts: {
  title: string;
  body: string;
  chatId: string;
}): Promise<void> {
  if (!notificationsSupported() || Notification.permission !== "granted") return;

  const options: NotificationOptions & { renotify?: boolean } = {
    body: opts.body,
    tag: `chat:${opts.chatId}`,
    renotify: true,
    icon: "/icon-192.png",
    data: { chatId: opts.chatId },
  };

  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.showNotification(opts.title, options);
      return;
    }
  } catch {
    // Fall through to the constructor below.
  }

  try {
    new Notification(opts.title, options);
  } catch {
    // Some browsers forbid the constructor entirely; nothing more we can do.
  }
}
