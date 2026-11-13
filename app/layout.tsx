import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { Providers } from "@/components/providers";
import { ThemedToaster } from "@/components/ThemedToaster";
import { PREFS_STORAGE_KEY } from "@/lib/app-prefs";

export const metadata: Metadata = {
  title: "MatChat",
  description: "Premium real-time messaging platform",
  // Enables install-to-homescreen, which is also what lets iOS deliver Web Push.
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon-192.png", apple: "/icon-192.png" },
  appleWebApp: {
    capable: true,
    title: "MatChat",
    statusBarStyle: "black-translucent",
    startupImage: [
      { url: "/splash/750x1334.png", media: "(device-width: 375px) and (device-height: 667px) and (-webkit-device-pixel-ratio: 2) and (orientation: portrait)" },
      { url: "/splash/1170x2532.png", media: "(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)" },
      { url: "/splash/1179x2556.png", media: "(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)" },
      { url: "/splash/1290x2796.png", media: "(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)" },
    ],
  },
  formatDetection: {
    telephone: false,
  },
};

/** Mobile/tablet viewport: no surprise zoom on input focus; cover notched phones. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0b1220" },
    { media: "(prefers-color-scheme: light)", color: "#f4f6fb" },
  ],
};

/**
 * Applies the saved day/night choice AND the interface direction before the
 * first paint.
 *
 * Preferences live in localStorage, which the server cannot read, so the HTML
 * always ships as `.dark` and `dir="ltr"`. Without this, a day-mode user saw
 * the dark theme flash on every load until PrefsProvider's effect ran after
 * hydration — and a Persian user would see the whole chrome jump from left to
 * right a moment later, which is worse than a colour flash. The script is
 * deliberately tiny, dependency-free and mirrors `shouldUseNight` +
 * `applyPrefsToDocument` in lib/app-prefs.ts (auto-night = 19:00–07:00; only
 * `fa` means RTL); both must be kept in sync with those functions.
 */
const THEME_BOOT_SCRIPT = `(function(){try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(
  PREFS_STORAGE_KEY,
)})||"{}");var n=p.autoNight?(function(){var h=new Date().getHours();return h<7||h>=19})():p.theme!=="day";var d=document.documentElement;var c=d.classList;c.toggle("day",!n);c.toggle("dark",n);var rtl=p.language==="fa";d.dir=rtl?"rtl":"ltr";d.lang=rtl?"fa":"en";}catch(e){}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The shell CSP forbids inline scripts without a nonce (proxy.ts mints one
  // per request and forwards it as x-nonce), and Next.js only stamps the nonce
  // on scripts IT generates — a hand-written inline script must carry the
  // nonce itself, or the policy this layout ships with would block its own
  // theme bootstrap. Reading headers also keeps every page dynamically
  // rendered, which the nonce contract requires anyway.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    // suppressHydrationWarning: the boot script may legitimately change the
    // class on <html> before React hydrates; React must not treat that as a
    // mismatch to repair.
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="font-sans antialiased bg-canvas text-ink">
        {/* Keyboard fast lane: the very first Tab puts "skip to content" on
            screen, so a keyboard user is not tabbing through the whole chat
            list before they can reach the conversation. It is clipped out of
            the pointer world, not hidden from screen readers (display:none
            would remove it from the accessibility tree too). */}
        <a
          href="#matchat-content"
          className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-[100] focus:rounded-xl focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white focus:shadow-modal"
        >
          Skip to content
        </a>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <Providers>
          {children}
          <ThemedToaster />
        </Providers>
      </body>
    </html>
  );
}
