/**
 * MatChat service worker — Web Push receiver.
 *
 * Scope is deliberately narrow: this worker does NOT cache or intercept fetches.
 * An offline/caching layer for a messaging app is its own project (stale threads
 * are worse than no threads), so this file only does what Phase 3 needs —
 * receive a push and focus the app when it is clicked.
 *
 * Served from /public so its scope is the site root, which is required for it to
 * receive pushes for the whole app.
 */

// Take over as soon as a new version is installed rather than waiting for every
// tab to close — otherwise a notification fix could sit unused for days.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    return; // Not ours, or corrupted in transit.
  }

  // An offline push service can deliver a ring after the caller has gone.
  if (payload.kind === "call" && (typeof payload.expiresAt !== "number" || payload.expiresAt <= Date.now())) return;
  const title = payload.title || "MatChat";
  const chatId = payload.chatId || null;
  const options = {
    body: payload.body || "",
    // Collapse repeats from the same conversation into one notification instead
    // of stacking twenty entries for one chatty group.
    tag: payload.tag || "matchat",
    renotify: true,
    // The payload is the whole story; the click handler needs the chat id.
    data: { chatId, messageId: payload.kind === "reminder" ? payload.messageId : null },
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    /*
     * Two shortcuts, offered only when there is a conversation to act on.
     *
     * Worth knowing before you look for them on a desktop: notification actions
     * are rendered by Android Chrome and ignored almost everywhere else, so on a
     * laptop the notification simply opens the thread when clicked. That is the
     * intended fallback, not a bug — the actions are an optimisation for the one
     * platform where the notification is the interface.
     *
     * "Reply" does not collect text. The web notifications spec has no inline
     * input, so pretending otherwise would mean a second tap anyway; it opens the
     * thread with the composer already focused, which is one keystroke from
     * typing.
     */
    actions: chatId && !payload.kind
      ? [
          { action: "reply", title: "Reply" },
          { action: "read", title: "Mark read" },
        ]
      : [],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const chatId = event.notification.data && event.notification.data.chatId;

  /*
   * "Mark read" is the one action that should NOT open the app: the whole point
   * is to clear a conversation you have already dealt with, and being thrown
   * into the thread for it defeats it. The request carries this browser's
   * session cookie (same-origin fetch), and the endpoint applies its own
   * participant check, so the worker is not trusted with anything — an attacker
   * who could forge the chat id would still only mark THEIR OWN chat read.
   */
  if (event.action === "read" && chatId) {
    event.waitUntil(
      fetch(`/api/chats/${encodeURIComponent(chatId)}/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        credentials: "same-origin",
      }).catch(() => {})
    );
    return;
  }

  // A plain click and "Reply" both open the thread; only Reply asks for the
  // composer to take focus.
  const params = new URLSearchParams();
  if (chatId) params.set("chat", chatId);
  if (chatId && event.notification.data.messageId) params.set("m", event.notification.data.messageId);
  if (event.action === "reply" && chatId) params.set("focus", "1");
  const query = params.toString();
  const url = query ? `/?${query}` : "/";

  // Prefer focusing a tab that is already open over spawning a duplicate.
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          if (chatId && "navigate" in client) client.navigate(url).catch(() => {});
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});

/*
 * ── The share target (7.7) ──────────────────────────────────────────────────
 * "Share → MatChat" on Android posts a multipart form here. A service worker
 * cannot send a POST through to the app, so the conventional trick is to stash
 * the payload in the Cache API and redirect to a page that reads it back. The
 * entry is deleted the moment the page collects it: a shared photo must not sit
 * in a cache on the device after it has been dealt with.
 *
 * The scope of this worker is the whole origin, which is what lets the manifest
 * name /share as the target — see scripts/ui-verify.ts, which asserts the two
 * agree.
 */
const SHARE_CACHE = "matchat-share-v1";

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/share") return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const cache = await caches.open(SHARE_CACHE);
        const title = String(form.get("title") || "");
        const text = String(form.get("text") || "");
        const urlField = String(form.get("url") || "");
        const file = form.get("files");
        let fileKey = null;
        if (file && typeof file === "object" && "arrayBuffer" in file) {
          fileKey = "shared-file";
          await cache.put(
            new Request(`/share-payload/${fileKey}`),
            new Response(await file.arrayBuffer(), {
              headers: {
                "content-type": file.type || "application/octet-stream",
                "x-file-name": encodeURIComponent(file.name || "shared"),
              },
            })
          );
        }
        await cache.put(
          "/share-payload/meta",
          new Response(JSON.stringify({ title, text, url: urlField, file: fileKey }), {
            headers: { "content-type": "application/json" },
          })
        );
      } catch {
        // A share we could not read still lands in the app, just empty-handed.
      }
      return Response.redirect("/share?src=sw", 303);
    })()
  );
});
