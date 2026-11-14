"use client";
import React, { createContext, useContext } from "react";

/**
 * Carries the authenticated user's id from the server layout into client
 * components.
 *
 * app/(app)/layout.tsx already validates the session and redirects when it is
 * missing, so the id is known on the server. Passing it down avoids the client
 * making a second round trip to /api/auth/get-session just to learn who is
 * logged in — which also matters for rendering, since message bubbles need to
 * know which side of the screen a message belongs on.
 */
const CurrentUserIdContext = createContext<string | null>(null);
const OfflineCacheContext = createContext(false);

export function CurrentUserProvider({
  userId,
  children,
  offlineCache = false,
}: {
  userId: string;
  offlineCache?: boolean;
  children: React.ReactNode;
}) {
  return <CurrentUserIdContext.Provider value={userId}><OfflineCacheContext.Provider value={offlineCache}>{children}</OfflineCacheContext.Provider></CurrentUserIdContext.Provider>;
}

export function useOfflineCacheEnabled(): boolean { return useContext(OfflineCacheContext); }

/** The signed-in user's id, or null outside the authenticated app shell. */
export function useCurrentUserId(): string | null {
  return useContext(CurrentUserIdContext);
}
