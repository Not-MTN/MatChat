"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React from "react";

/** Full-screen branded layout shared by the login / register screens. */
export function AuthShell({
  children,
  showDemo,
}: {
  children: React.ReactNode;
  showDemo?: boolean;
}) {
  return (
    <div className="auth-backdrop mesh-bg relative flex min-h-dvh flex-col overflow-y-auto px-4 py-10 text-ink">
      {/* Floating decorative orbs */}
      <div
        className="pointer-events-none absolute top-[10%] right-[5%] h-80 w-80 rounded-full opacity-20 blur-3xl float-slow"
        style={{ background: "radial-gradient(circle, rgba(16,185,129,0.3), transparent 70%)" }}
      />
      <div
        className="pointer-events-none absolute bottom-[15%] left-[8%] h-64 w-64 rounded-full opacity-15 blur-3xl float-delayed"
        style={{ background: "radial-gradient(circle, rgba(139,92,246,0.25), transparent 70%)" }}
      />

      <div className="m-auto w-full max-w-[400px] lg:grid lg:max-w-5xl lg:grid-cols-[1fr_440px] lg:items-center lg:gap-16">
        {/* Logo & branding */}
        <div className="fade-up flex flex-col items-center lg:items-start">
          <div className="relative">
            <div className="flex h-[72px] w-[72px] items-center justify-center rounded-[22px] bg-gradient-to-br from-accent to-accent-strong text-white shadow-lg glow-accent-xl pulse-glow">
              <svg width="36" height="36" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 1 3 6v6c0 5 3.8 9.3 9 11 5.2-1.7 9-6 9-11V6L12 1z" opacity="0.95" />
              </svg>
            </div>
            {/* Glow ring */}
            <div className="absolute inset-0 -z-10 scale-[1.8] rounded-[26px] bg-accent/8 blur-2xl" />
          </div>
          <h1 className="fade-up mt-5 text-[34px] font-black tracking-tight" style={{ animationDelay: "60ms" }}>
            MatChat<span className="bg-gradient-to-r from-accent to-wordmark-end bg-clip-text text-transparent">.</span>
          </h1>
          <p className="fade-up mt-1.5 text-[15px] text-mist" style={{ animationDelay: "120ms" }}><PersianText text={"Better chats. Closer people."} /></p>
        </div>

        <div className="w-full">
        {/* Form card */}
        <div
          className="fade-up mt-9 rounded-3xl border border-line bg-panel/85 p-6 shadow-modal backdrop-blur-sm sm:p-8"
          style={{ animationDelay: "180ms" }}
        >
          {children}
        </div>

        {/* Demo info */}
        {showDemo && (
          <div className="fade-up mt-5 rounded-2xl border border-accent/20 bg-accent/[0.06] p-4 text-center text-[13px] leading-relaxed text-mist backdrop-blur-sm" style={{ animationDelay: "300ms" }}>
            <span className="font-semibold text-ink"><PersianText text={"This is a demo build."} /></span>
            <br />
            <PersianText text={"Demo account:"} />
            <span className="ms-1.5 rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12px] text-accent">
              demo@matchat.app
            </span>
            <span className="mx-1">·</span>
            <span className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12px] text-accent">
              demo1234
            </span>
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
