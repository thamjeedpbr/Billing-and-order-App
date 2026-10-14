/**
 * The Windows / Mac app (desktop/, docs/18-desktop-offline.md) exposes `window.desktop`; in a browser it is undefined.
 * Client-side only.
 */
type DesktopBridge = { isDesktop: true; platform: string; print: (kind: "receipt" | "document") => Promise<{ ok: boolean; error?: string }> };
declare global { interface Window { desktop?: DesktopBridge } }

export const desktop = (): DesktopBridge | undefined => (typeof window === "undefined" ? undefined : window.desktop);

/**
 * Print this page. In the desktop app a receipt / document goes straight to the printer chosen for it (Printers menu),
 * with the system dialog only when none is chosen; in a browser it is the usual print dialog.
 */
export function printPage(kind: "receipt" | "document" = "document") {
  const d = desktop();
  if (d) void d.print(kind);
  else window.print();
}
