"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  applyPrefsToDocument,
  DEFAULT_CHAT_PREFS,
  loadLocalPrefs,
  saveLocalPrefs,
  type ChatPrefs,
} from "@/lib/app-prefs";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 1_000,
            refetchOnWindowFocus: true,
            retry: 1,
            refetchOnReconnect: true,
          },
          mutations: { retry: 0 },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <PrefsProvider>{children}</PrefsProvider>
    </QueryClientProvider>
  );
}

const PrefsContext = createContext<{
  prefs: ChatPrefs;
  setPrefs: (patch: Partial<ChatPrefs>) => void;
  replacePrefs: (next: ChatPrefs) => void;
}>({
  prefs: DEFAULT_CHAT_PREFS,
  setPrefs: () => {},
  replacePrefs: () => {},
});

function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setState] = useState<ChatPrefs>(DEFAULT_CHAT_PREFS);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const loaded = loadLocalPrefs();
    setState(loaded);
    applyPrefsToDocument(loaded);
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    applyPrefsToDocument(prefs);
    saveLocalPrefs(prefs);
    applyAppIcon(prefs.appIcon);
  }, [prefs, ready]);

  useEffect(() => {
    if (!prefs.autoNight) return;
    const id = window.setInterval(() => applyPrefsToDocument(prefs), 60_000);
    return () => window.clearInterval(id);
  }, [prefs]);

  const setPrefs = useCallback((patch: Partial<ChatPrefs>) => {
    setState((prev) => {
      const next = {
        ...prev,
        ...patch,
        privacy: { ...prev.privacy, ...(patch.privacy ?? {}) },
      };
      void fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefs: next }),
      }).catch(() => {});
      return next;
    });
  }, []);

  const replacePrefs = useCallback((next: ChatPrefs) => {
    setState({ ...DEFAULT_CHAT_PREFS, ...next, privacy: { ...DEFAULT_CHAT_PREFS.privacy, ...next.privacy } });
  }, []);

  const value = useMemo(() => ({ prefs, setPrefs, replacePrefs }), [prefs, setPrefs, replacePrefs]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs() {
  return useContext(PrefsContext);
}

function applyAppIcon(id: ChatPrefs["appIcon"]) {
  if (typeof document === "undefined") return;
  const hue =
    id === "vintage" ? "#c4a574" : id === "aqua" ? "#3ad7c8" : id === "dark" ? "#1a2737" : "#2f9bff";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${hue}"/><text x="16" y="22" text-anchor="middle" font-size="16" font-family="sans-serif" fill="white">M</text></svg>`;
  let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  link.type = "image/svg+xml";
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
