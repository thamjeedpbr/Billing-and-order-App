import type { Metadata, Viewport } from "next";
// Fonts are packaged with the app (@fontsource), not fetched from Google during `next build`: that download failed
// now and then in CI, and the desktop app has to build and run offline anyway. Names are set in globals.css.
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/poppins/700.css"; // the "Quikpair" wordmark only (components/brand/Logo.tsx)
import "./globals.css";

export const metadata: Metadata = { title: "Quikpair ERP", description: "POS, orders, stock, kitchen, manufacturing" };
/** The phone keyboard shrinks the page instead of covering it, so sticky Save bars stay above the keys. */
export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
