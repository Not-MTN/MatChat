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
import { MusicPlayerBridge } from "@/components/music/MusicPlayerBridge";
import { setHapticsEnabled } from "@/lib/haptics";
import { setSoundsEnabled } from "@/lib/sounds";
import { setUiLanguage } from "@/lib/ui-toast";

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
      {/*
        No realtime stream here. These providers also wrap the login screen,
        where the stream can only be refused; it is opened by AppSessionBridge
        in the authenticated layout instead.
      */}
      <PrefsProvider>
        {children}
        {/*
          Global audio chrome. Same lifetime rationale as the realtime stream: the
          player must survive every in-app navigation (chat switches, modals,
          the music surface) because the product IS the player. Mounted here,
          not inside any screen. Renders nothing until a track is active.
        */}
        <MusicPlayerBridge />
      </PrefsProvider>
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

  // Haptics are off by default and follow the preference, not the device: a
  // tablet with a motor is still not a phone in your hand.
  useEffect(() => {
    setHapticsEnabled(prefs.haptics);
  }, [prefs.haptics]);

  // Sound design is off by default too, and one switch turns all four moments
  // on. Turning it off also closes the AudioContext (see lib/sounds.ts).
  useEffect(() => {
    setSoundsEnabled(prefs.sounds);
  }, [prefs.sounds]);

  // Toasts fire from plain callbacks too — keep the module-level language
  // mirror (lib/ui-toast.ts) current so feedback lands in the user's language.
  useEffect(() => {
    setUiLanguage(prefs.language);
  }, [prefs.language]);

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
