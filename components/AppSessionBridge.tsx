"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useRealtimeSync } from "@/lib/realtime-client";
import { ListeningBridge } from "@/components/music/ListeningBridge";
import { useAccountChangeGuard } from "@/lib/auth-boundary";
import { OfflineSendQueue } from "@/components/OfflineSendQueue";

/**
 * Everything that must exist exactly while somebody is signed in. Renders
 * nothing.
 *
 * It lives in the authenticated layout (app/(app)/layout.tsx), not in the root
 * providers, and the difference is the login screen: the root providers wrap
 * it too. The realtime stream used to be opened from there "unconditionally",
 * on the theory that a signed-out visitor costs one refused request. But
 * EventSource never retries a refused request, and signing in did not reload
 * the page — so the stream that was refused on the login screen stayed dead
 * for the whole session that followed, and the app ran on its fallback polling
 * without saying so.
 *
 * A layout is not re-mounted by navigation between its own pages, so the
 * stream still survives every chat switch, modal and deep link — the reason it
 * was hoisted in the first place.
 *
 *   • useRealtimeSync      — holds the tab's one SSE connection and turns its
 *                            frames into cache invalidations.
 *   • useAccountChangeGuard — reloads this tab if the browser's account
 *                            changes in another tab (lib/auth-boundary.ts).
 */
export function AppSessionBridge() {
  const queryClient = useQueryClient();
  useRealtimeSync(queryClient);
  useAccountChangeGuard();
  return <><ListeningBridge /><OfflineSendQueue /></>;
}
