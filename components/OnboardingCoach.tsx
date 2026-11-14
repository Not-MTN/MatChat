"use client";
import React, { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";

const steps = [
  { target: "new-chat", text: "Use New chat to start a conversation." },
  { target: "search", text: "Use search to find conversations and messages." },
  { target: "menu", text: "Open the menu for Settings and more." },
] as const;

/** Offered once, only to the account that just completed onboarding in this tab. */
export function OnboardingCoach({ userId }: { userId: string | null }) {
  const t = useT();
  const [step, setStep] = useState<number | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    if (!userId) return;
    const timer = window.setTimeout(() => {
      try {
        if (sessionStorage.getItem("matchat:coach-user") === userId) {
          sessionStorage.removeItem("matchat:coach-user");
          setStep(0);
        }
      } catch { /* Storage unavailable: skip the optional tour. */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [userId]);
  useEffect(() => {
    if (step === null) return;
    const update = () => {
      const target = document.querySelector<HTMLElement>(`[data-coach="${steps[step].target}"]`);
      if (!target) return;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) { setPosition(null); return; }
      setPosition({ top: Math.max(8, Math.min(window.innerHeight - 160, rect.bottom + 8)), left: Math.max(8, Math.min(rect.left, window.innerWidth - 288)) });
    };
    const frame = requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [step]);
  if (step === null || !position) return null;
  return <section role="dialog" aria-label={t("Getting started")} className="fixed z-[60] w-[280px] rounded-xl border border-line bg-panel p-4 text-ink shadow-elevated-2" style={position}>
    <p className="text-sm font-semibold">{t(steps[step].text)}</p>
    <div className="mt-3 flex items-center justify-between gap-3"><button type="button" onClick={() => setStep(null)} className="min-h-11 px-2 text-sm text-mist">{t("Skip tour")}</button><button type="button" onClick={() => setStep(step === steps.length - 1 ? null : step + 1)} className="min-h-11 rounded-lg bg-accent px-4 text-sm font-semibold text-white">{t(step === steps.length - 1 ? "Done" : "Next")}</button></div>
  </section>;
}
