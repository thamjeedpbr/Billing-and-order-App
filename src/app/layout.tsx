import type { Metadata } from "next";
import { IBM_Plex_Sans, JetBrains_Mono, Poppins } from "next/font/google";
import "./globals.css";

const plex = IBM_Plex_Sans({ subsets: ["latin"], variable: "--font-plex", display: "swap", weight: ["400", "500", "600", "700"] });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap", weight: ["400", "600"] });
// the "Quikpair" wordmark only (components/brand/Logo.tsx), matching quikpair.com
const poppins = Poppins({ subsets: ["latin"], variable: "--font-poppins", display: "swap", weight: ["700"] });

export const metadata: Metadata = { title: "Quikpair ERP", description: "POS, orders, stock, kitchen, manufacturing" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${plex.variable} ${mono.variable} ${poppins.variable}`}>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
