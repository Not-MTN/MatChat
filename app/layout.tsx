import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "sonner";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: "MatChat",
  description: "Premium real-time messaging platform",
  // Enables install-to-homescreen, which is also what lets iOS deliver Web Push.
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon-192.png", apple: "/icon-192.png" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="font-sans antialiased bg-canvas text-ink">
        <Providers>{children}</Providers>
        <Toaster position="top-center" richColors closeButton theme="dark" toastOptions={{ style: { background: "#15202f", border: "1px solid rgba(148,174,204,0.16)", color: "#eef2f7" } }} />
      </body>
    </html>
  );
}
