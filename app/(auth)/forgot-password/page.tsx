import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { ForgotPasswordForm } from "@/components/auth/RecoveryForms";

export const metadata: Metadata = { title: "Forgot password · MatChat" };

/**
 * /forgot-password — requests a reset link.
 *
 * Reachable without a session (proxy.ts lists it alongside /login), and it says
 * nothing about whether the address it was given belongs to an account. See
 * components/auth/RecoveryForms.tsx for the form and the reasoning.
 */
export default function ForgotPasswordPage() {
  return (
    <AuthShell>
      <h2 className="text-xl font-bold text-ink">Reset your password</h2>
      <p className="mt-0.5 text-sm text-mist">
        Tell us the address you sign in with. If it has an account, we send a link that works once and
        expires in 15 minutes.
      </p>
      <ForgotPasswordForm />
    </AuthShell>
  );
}
