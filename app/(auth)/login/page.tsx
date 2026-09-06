"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "@/lib/auth-client";
import { AuthShell } from "@/components/auth/AuthShell";

// Build-time opt-in (npm run dev:demo), OR the server's own answer: with no
// DATABASE_URL the app now auto-boots the seeded in-memory database in
// development, so the demo account must be offered even when the env var was
// not set at build time.
const DEMO_ENV = process.env.NEXT_PUBLIC_MATCHAT_DEMO === "1";

export default function LoginPage() {
  const [demo] = useDemoMode();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const result = await signIn.email({ email, password });
      if (result.error) {
        setError(result.error.message || "Login failed");
      } else {
        // Login history is recorded server-side at the auth route, so a
        // sign-in is logged even when it does not come from this page.
        router.push("/");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell showDemo={demo}>
      <h2 className="text-xl font-bold text-ink">Welcome back</h2>
      <p className="mt-0.5 text-sm text-mist">Sign in to keep the conversation going.</p>

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        {error && (
          <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-danger">
            {error}
          </div>
        )}

        <Field label="Email">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            className="mc-input"
            placeholder="you@example.com"
          />
        </Field>

        <Field label="Password">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
            className="mc-input"
            placeholder="••••••••"
          />
        </Field>

        {demo && (
          <button
            type="button"
            onClick={() => {
              setEmail("demo@matchat.app");
              setPassword("demo1234");
            }}
            className="w-full rounded-xl bg-panel-2 py-2.5 text-center text-sm font-medium text-accent transition-colors hover:bg-elev"
          >
            Fill in the demo account
          </button>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white shadow-[0_10px_30px_-8px_rgba(47,155,255,0.7)] transition-all hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
        >
          {loading ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-mist">
        Don&apos;t have an account?{" "}
        <Link href="/register" className="font-semibold text-accent hover:underline">
          Create one
        </Link>
      </p>
    </AuthShell>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1.5 block text-[13px] font-medium text-mist">{label}</span>
      {children}
    </div>
  );
}

/**
 * True when the server is answering from the seeded demo database.
 *
 * /api/health is public and cheap; when no DATABASE_URL is configured the dev
 * fallback boots the demo DB, and its answer (checks.DATABASE_URL === "demo")
 * is the source of truth — it also knows when the boot failed.
 */
function useDemoMode(): [boolean] {
  const [demo, setDemo] = React.useState(DEMO_ENV);
  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { checks?: { DATABASE_URL?: string } } | null) => {
        if (!cancelled && json?.checks?.DATABASE_URL === "demo") setDemo(true);
      })
      .catch(() => {
        /* not a demo build; keep the normal form */
      });
    return () => {
      cancelled = true;
    };
  }, [demo]);
  return [demo];
}
