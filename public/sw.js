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

  const title = payload.title || "MatChat";
  const options = {
    body: payload.body || "",
    // Collapse repeats from the same conversation into one notification instead
    // of stacking twenty entries for one chatty group.
    tag: payload.tag || "matchat",
    renotify: true,
    // The payload is the whole story; the click handler needs the chat id.
    data: { chatId: payload.chatId || null },
    icon: "/icon-192.png",
    badge: "/icon-192.png",
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const chatId = event.notification.data && event.notification.data.chatId;
  const url = chatId ? `/?chat=${encodeURIComponent(chatId)}` : "/";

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
