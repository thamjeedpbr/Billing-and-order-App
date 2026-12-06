import { desktopReachesWebsite, isDesktop } from "@/lib/runtime";

/**
 * The address customer links start with (shared invoice /i, statement /s, repair tracking /t, rental /r, feedback /f,
 * investor /iv). The website's: on the hosted app APP_URL, on a shop PC the website it syncs with (DESKTOP_APP_URL) —
 * never the PC's own 127.0.0.1 / Wi-Fi address, which a customer's phone can't open. The link works there once the
 * record has synced. null = not known here: the browser then uses the address in use (window.location.origin).
 * Server-side only (reads the server's environment).
 */
export function publicLinkOrigin(): string | null {
  const trim = (u: string | undefined) => (u ?? "").trim().replace(/\/+$/, "") || null;
  if (isDesktop()) return desktopReachesWebsite() ? trim(process.env.DESKTOP_APP_URL) ?? "https://erp.quikpair.com" : null;
  return trim(process.env.APP_URL);
}
