"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRealtimeSync } from "@/lib/realtime-client";
import {
  applyPrefsToDocument,
  DEFAULT_CHAT_PREFS,
  loadLocalPrefs,
  saveLocalPrefs,
  type ChatPrefs,
} from "@/lib/app-prefs";
import { MusicPlayerBridge } from "@/components/music/MusicPlayerBridge";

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
      <RealtimeBridge queryClient={queryClient} />
      <PrefsProvider>
        {children}
        {/*
          Global audio chrome. Same lifetime rationale as RealtimeBridge: the
          player must survive every in-app navigation (chat switches, modals,
          the music surface) because the product IS the player. Mounted here,
          not inside any screen. Renders nothing until a track is active.
        */}
        <MusicPlayerBridge />
      </PrefsProvider>
    </QueryClientProvider>
  );
}

/**
 * Holds the single SSE connection for the tab and turns incoming events into
 * cache invalidations. Renders nothing.
 *
 * It sits inside QueryClientProvider (it needs the client) but outside the app
 * tree, so the stream's lifetime follows the provider rather than any screen:
 * navigating between chats must not tear the connection down and rebuild it.
 *
 * The stream is opened unconditionally; /api/events answers 401 for a signed-out
 * visitor and EventSource simply stops, which costs one request on the login
 * page and keeps this component free of auth knowledge.
 */
function RealtimeBridge({ queryClient }: { queryClient: QueryClient }) {
  useRealtimeSync(queryClient);
  return null;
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

  // Hydration, not laziness: preferences live in localStorage, which the server
  // cannot read, and `prefs` feeds rendered output (chatListView, text size).
  // Seeding useState from localStorage directly would make the server render
  // defaults and the first client render the stored values — a hydration
  // mismatch. So the first paint is deliberately the SSR-safe defaults and the
  // stored values are applied immediately afterwards, which is exactly the
  // pattern this rule cannot distinguish from an accidental effect-loop.
  useEffect(() => {
    const loaded = loadLocalPrefs();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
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
    id === "vintage" ? "#c4a574" : id === "aqua" ? "#3ad7c8" : id === "dark" ? "#1a2737" : "#10B981";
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
