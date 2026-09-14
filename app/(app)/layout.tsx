import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { CurrentUserProvider } from "@/lib/current-user";
import { EmailVerificationNotice } from "@/components/EmailVerificationNotice";

export const dynamic = "force-dynamic";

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
    redirect("/login");
  }

  if (!session) redirect("/login");

  return (
    <CurrentUserProvider userId={session.user.id}>
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-canvas text-ink">
        {/* Unverified addresses are the reason a lost password stays lost, so the
            nudge lives above the app frame rather than inside a settings pane. */}
        <EmailVerificationNotice />
        {/* The <main> landmark is where a screen reader's "main" shortcut lands,
            and the id is the skip-link target from the root layout. */}
        <main id="matchat-content" className="flex min-h-0 flex-1 overflow-hidden">
          {children}
        </main>
      </div>
    </CurrentUserProvider>
  );
}
