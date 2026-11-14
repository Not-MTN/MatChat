import { ShareReceiver } from "./ShareReceiver";

/**
 * `/share` — where the OS puts things you send to MatChat (7.7).
 *
 * The manifest declares a `share_target` pointing here; the service worker
 * catches the POST (a page cannot), stashes the payload in the Cache API and
 * redirects back to this route, which hands the text to the composer. When the
 * worker is not installed or the share came through the URL (`?text=…`), the
 * same screen reads the query instead — so the feature degrades to something
 * that still works rather than to a blank page.
 */
export const metadata = { title: "Share to MatChat" };

export default function SharePage() {
  return <ShareReceiver />;
}
