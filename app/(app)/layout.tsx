import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { CurrentUserProvider } from "@/lib/current-user";

/**
 * Authenticated app shell.
 *
 * This is the real authorization boundary: proxy.ts only checks that a session
 * cookie exists, which is a routing hint and trivially forgeable. The session is
 * validated against the database here, and every /api/* handler re-validates it
 * independently via requireUser().
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");

  return (
    <CurrentUserProvider userId={session.user.id}>
      <div className="flex h-screen overflow-hidden bg-[#0a0a0a] text-white">{children}</div>
    </CurrentUserProvider>
  );
}
