"use client";
import React, { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";

/** Optional, account-scoped and local to this device. Hidden if storage is unavailable. */
export function DiscoveryHint({ userId, id, text }: { userId?: string | null; id: string; text: string }) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!userId) return;
    const timer = window.setTimeout(() => {
      try { setVisible(localStorage.getItem(`matchat:hint:${userId}:${id}`) !== "dismissed"); } catch { /* optional */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [id, userId]);
  if (!visible) return null;
  return <div className="flex items-center gap-2 border-b border-line bg-panel-2 px-3 py-1 text-xs text-mist" role="note">
    <span className="min-w-0 flex-1">{t(text)}</span>
    <button type="button" className="min-h-11 px-2 text-accent" onClick={() => {
      try { localStorage.setItem(`matchat:hint:${userId}:${id}`, "dismissed"); } catch { /* hide for this mount */ }
      setVisible(false);
    }}>{t("Dismiss")}</button>
  </div>;
}
