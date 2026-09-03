"use client";
import React, { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * App-wide data providers.
 *
 * React Query owns server state for the chat UI: it drives the polling that makes
 * conversations live, dedupes concurrent requests for the same data, and pauses
 * refetching when the tab is backgrounded so an idle client costs nothing.
 *
 * The client is created in a useState initialiser so each browser tab gets
 * exactly one instance and it survives re-renders.
 */
export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Polls replace data wholesale, so a short staleTime avoids a
            // redundant fetch immediately after each interval tick.
            staleTime: 1_000,
            refetchOnWindowFocus: true,
            retry: 1,
            // Never keep a failed query retrying forever in the background.
            refetchOnReconnect: true,
          },
          mutations: { retry: 0 },
        },
      })
  );

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
