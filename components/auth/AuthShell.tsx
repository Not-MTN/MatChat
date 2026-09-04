"use client";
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
    <div className="auth-backdrop flex min-h-dvh items-center justify-center overflow-y-auto px-4 py-10 text-ink">
      <div className="w-full max-w-[400px]">
        <div className="flex flex-col items-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-[20px] bg-accent text-white shadow-[0_16px_44px_-10px_rgba(47,155,255,0.7)]">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 1 3 6v6c0 5 3.8 9.3 9 11 5.2-1.7 9-6 9-11V6L12 1z" opacity="0.95" />
            </svg>
          </div>
          <h1 className="mt-4 text-3xl font-black tracking-tight">
            MatChat<span className="text-accent">.</span>
          </h1>
          <p className="mt-1 text-sm text-mist">Private, fast messaging</p>
        </div>

        <div className="modal-in mt-8 rounded-3xl border border-line bg-panel/90 p-6 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.7)] backdrop-blur-xl sm:p-8">
          {children}
        </div>

        {showDemo && (
          <div className="mt-5 rounded-2xl border border-accent/20 bg-accent/[0.07] p-4 text-center text-[13px] leading-relaxed text-mist">
            <span className="font-semibold text-ink">This is a demo build.</span>
            <br />
            Demo account:
            <span className="ml-1.5 rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12px] text-accent">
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
  );
}
