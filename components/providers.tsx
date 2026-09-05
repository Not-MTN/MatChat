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

  useEffect(() => {
    const loaded = loadLocalPrefs();
    setState(loaded);
    applyPrefsToDocument(loaded);
  }, []);

  useEffect(() => {
    applyPrefsToDocument(prefs);
    saveLocalPrefs(prefs);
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
