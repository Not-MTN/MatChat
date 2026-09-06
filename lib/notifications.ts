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
    const existing = await reg.pushManager.getSubscription();
    const sub =
      existing ??
      (await reg.pushManager.subscribe({
        // Required by every current browser: we may only push messages the user
        // will actually see.
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey) as BufferSource,
      }));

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
