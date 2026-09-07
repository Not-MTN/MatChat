"use client";
import { Toaster } from "sonner";
import { usePrefs } from "@/components/providers";
import { shouldUseNight } from "@/lib/app-prefs";

/**
 * Sonner toasts, coloured to match the active theme.
 *
 * Toasts are portalled to <body>, so they cannot inherit from the app shell —
 * they need the theme handed to them. The surface colours come straight from
 * the design tokens so a day-mode toast is a white card with dark text, and a
 * night toast the same slate as every other floating panel.
 */
export function ThemedToaster() {
  const { prefs } = usePrefs();
  const night = shouldUseNight(prefs);
  return (
    <Toaster
      position="top-center"
      richColors
      closeButton
      theme={night ? "dark" : "light"}
      toastOptions={{
        style: {
          background: "var(--color-pop)",
          border: "1px solid var(--color-line)",
          color: "var(--color-ink)",
          boxShadow: "var(--mc-shadow-pop)",
        },
      }}
    />
  );
}
