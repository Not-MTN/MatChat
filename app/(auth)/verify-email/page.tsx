import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { VerifyEmailPanel } from "@/components/auth/RecoveryForms";

export const metadata: Metadata = { title: "Confirm your email · MatChat" };

/**
 * /verify-email?token=… — confirms an address from the verification link.
 *
 * The public-route list in proxy.ts has to include this page: the link is often
 * opened in a fresh browser or a phone, where nobody is signed in yet, and a
 * redirect to /login would eat the token.
 */
export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  return <VerifyEmailGate searchParams={searchParams} />;
}

async function VerifyEmailGate({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const value = Array.isArray(token) ? token[0] ?? "" : token ?? "";
  // A verification token is a JWT (three dot-separated base64url segments).
  // Anything else is a mangled link, and there is no reason to send it to the
  // API — the endpoint would reject it anyway, and this way the page can say
  // something specific instead of showing a server error code.
  const looksLikeJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
  return (
    <AuthShell>
      <h2 className="text-xl font-bold text-ink">Confirm your email</h2>
      <p className="mt-0.5 text-sm text-mist">
        One click and your address is on file — it is what lets us send you a reset link later.
      </p>
      <VerifyEmailPanel token={looksLikeJwt ? value : ""} />
    </AuthShell>
  );
}
