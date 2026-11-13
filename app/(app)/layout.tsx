import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { accountIsActive } from "@/lib/moderation";
import { headers } from "next/headers";
import { CurrentUserProvider } from "@/lib/current-user";
import { AppSessionBridge } from "@/components/AppSessionBridge";
import { EmailVerificationNotice } from "@/components/EmailVerificationNotice";
import { ConnectionDot } from "@/components/ConnectionDot";
import { REQUEST_PATH_HEADER } from "@/lib/auth-proxy";
import { safeRedirectTarget } from "@/lib/safe-redirect";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

/**
 * Where to send a request whose session did not survive validation.
 *
 * The redirect goes through app/api/session/expire/route.ts rather than
 * straight to the login form, and the difference is the dead cookie itself:
 *
 *   • proxy.ts decides routing from cookie *presence* alone, so as long as the
 *     worthless cookie is still in the browser, every request keeps being
 *     treated as signed-in-but-invalid. That is what made the auth screens
 *     unreachable — /register bounced to "/", "/" bounced to /login?stale=1,
 *     and the login page's "Create one" link bounced straight back, so a
 *     visitor trying to make their first account got "Your session has ended —
 *     sign in again" with nowhere to click. The login form only ever escaped
 *     the loop by URL flag; /register had no escape at all.
 *   • A Server Component cannot write cookies (`cookies()` is read-only during
 *     render), so the shell cannot bury the dead session itself. The expiry
 *     route can, and it re-validates first, so a database blip does not sign
 *     anybody out and no URL parameter can.
 *
 * The destination still travels along: proxy.ts remembers where an *anonymous*
 * visitor was heading, but it believed this visitor was signed in, so it never
 * wrote that down. The path it stamped on the request is the only record left
 * of what the person actually asked for; safeRedirectTarget re-checks it (a
 * root-relative path on this origin, nothing else) before it is used. The
 * expiry route hands it to the login page as `?stale=1&redirect=…`, which is
 * what keeps both the explanation and the deep link alive.
 */
async function loginUrlForRejectedSession(): Promise<string> {
  const requestHeaders = await headers();
  const target = safeRedirectTarget(requestHeaders.get(REQUEST_PATH_HEADER));
  return target
    ? `/api/session/expire?redirect=${encodeURIComponent(target)}`
    : "/api/session/expire";
}

/**
 * Authenticated app shell.
 *
 * This is the real authorization boundary: proxy.ts only checks that a session
 * cookie exists, which is a routing hint and trivially forgeable. The session is
 * validated against the database here, and every /api/* handler re-validates it
 * independently via requireUser().
 *
 * NOTE: This was the source of the Vercel "This page couldn't load" crash.
 * `auth.api.getSession` performs a database lookup. When DATABASE_URL is
 * missing/malformed or the Neon DB has not been migrated, that call throws
 * instead of returning null. Previously the throw propagated out of this server
 * component, causing Next.js to render the error digest page. We now treat any
 * error as unauthenticated and redirect to /login while logging the cause to
 * Vercel's runtime logs for diagnosis.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let session: Awaited<ReturnType<typeof auth.api.getSession>> | null = null;
  try {
    session = await auth.api.getSession({ headers: await headers() });
    if (session && !(await accountIsActive(db, session.user.id))) session = null;
  } catch (err) {
    // Log full error server-side so Vercel → Runtime Logs shows the DB cause.
    // The user only sees a redirect to /login, not an error digest.
    console.error("[AppLayout] getSession failed — redirecting to /login:", err);
    // Common misconfiguration hints for faster diagnosis.
    if (!process.env.DATABASE_URL) {
      console.error("[AppLayout] DATABASE_URL is not set. Set it in Vercel → Project → Settings → Environment Variables and redeploy.");
    }
    // Inspect the error for missing-table clues (migrations not run).
    const msg = err instanceof Error ? err.message : String(err);
    if (/relation .* does not exist/i.test(msg) || /does not exist/i.test(msg) && /table|relation/i.test(msg)) {
      console.error("[AppLayout] Hint: database tables missing — run `npm run db:push` (or drizzle-kit push) against the Neon DATABASE_URL and redeploy.");
    }
    redirect(await loginUrlForRejectedSession());
  }

  if (!session) redirect(await loginUrlForRejectedSession());

  return (
    <CurrentUserProvider userId={session.user.id} offlineCache={await isFeatureEnabled(db, "offline.read-cache")}>
      {/* The realtime stream and the account-change guard: signed-in only. */}
      <AppSessionBridge />
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-canvas text-ink">
        {/* Unverified addresses are the reason a lost password stays lost, so the
            nudge lives above the app frame rather than inside a settings pane. */}
        <EmailVerificationNotice />
        {/* The <main> landmark is where a screen reader's "main" shortcut lands,
            and the id is the skip-link target from the root layout. */}
        <main id="matchat-content" className="flex min-h-0 flex-1 overflow-hidden">
          {children}
        </main>
        {/* Invisible while the stream is delivering; a dot only when it is not. */}
        <ConnectionDot />
      </div>
    </CurrentUserProvider>
  );
}
