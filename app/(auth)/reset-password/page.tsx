import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetPasswordForm } from "@/components/auth/RecoveryForms";

export const metadata: Metadata = { title: "Choose a new password · MatChat" };

/**
 * /reset-password?token=… — spends a reset token.
 *
 * Server component on purpose: the token arrives in the query string, so the
 * page reads it here and hands it to the form as a prop rather than shipping a
 * client component that touches window.location (which would read a stale URL
 * during hydration and, worse, make the token available to any client-side
 * router rewrite). Better Auth's own callback redirects here with `?token=`,
 * and the token is single-use at the API — this page only displays state.
 */
export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  return <ResetPasswordGate searchParams={searchParams} />;
}

async function ResetPasswordGate({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const value = Array.isArray(token) ? token[0] ?? "" : token ?? "";
  // Length/charset guard before it reaches the DOM: a token is 24 url-safe
  // characters, and anything else is a malformed link, not a credential.
  const safe = /^[A-Za-z0-9_-]{16,64}$/.test(value) ? value : "";
  return (
    <AuthShell>
      <h2 className="text-xl font-bold text-ink">Choose a new password</h2>
      <p className="mt-0.5 text-sm text-mist">
        {safe
          ? "Pick something you have not used here before. Setting it signs every other device out."
          : "Paste the reset code from your email or a linked recovery bot."}
      </p>
      <ResetPasswordForm initialToken={safe} />
    </AuthShell>
  );
}
