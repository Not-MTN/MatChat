"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signUp } from "@/lib/auth-client";
import { AuthShell } from "@/components/auth/AuthShell";

export default function RegisterPage() {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    if (username.includes(" ")) {
      setError("Usernames can't contain spaces.");
      setLoading(false);
      return;
    }

    try {
      // username & bio are registered via Better Auth additionalFields. Spread
      // them so TypeScript's excess-property check doesn't reject the custom keys.
      const result = await signUp.email({
        email,
        password,
        name: displayName.trim() || username,
        ...{
          username: username.toLowerCase().trim(),
          bio: bio.trim(),
        },
      });

      if (result.error) {
        setError(result.error.message || "Registration failed");
      } else {
        void fetch("/api/security/login-events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ method: "register" }),
          cache: "no-store",
        }).catch(() => {});
        router.push("/");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <h2 className="text-xl font-bold text-ink">Create your account</h2>
      <p className="mt-0.5 text-sm text-mist">Just a few details to get you chatting.</p>

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        {error && (
          <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-danger">
            {error}
          </div>
        )}

        <Field label="Display name">
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="mc-input"
            placeholder="e.g. Ada Lovelace"
          />
        </Field>

        <Field label="Username">
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-mist">@</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_.]/g, "").toLowerCase())}
              required
              className="mc-input pl-7"
              placeholder="yourname"
            />
          </div>
        </Field>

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

        <Field label="Bio (optional)">
          <textarea
            value={bio}
            onChange={(e) => setBio(e.target.value.slice(0, 200))}
            rows={2}
            className="mc-textarea resize-none"
            placeholder="A little about yourself…"
          />
        </Field>

        <Field label="Password">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            className="mc-input"
            placeholder="8+ characters"
          />
        </Field>

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white shadow-[0_10px_30px_-8px_rgba(47,155,255,0.7)] transition-all hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
        >
          {loading ? "Creating account…" : "Create account"}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-mist">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-accent hover:underline">
          Sign in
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
