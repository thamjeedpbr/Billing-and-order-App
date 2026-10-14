import "server-only";

/**
 * The desktop app's published releases (docs/18 §Releasing): every release uploads its installers and a `desktop.json`
 * manifest to the download storage (Cloudflare R2) at DESKTOP_DOWNLOAD_URL — the same address installed apps update
 * from. The Settings › Desktop app page reads the manifest; a new release replaces it, so the buttons always give
 * the newest version.
 */
export type DesktopRelease = {
  version: string; date: string; notes: string | null; signed: { windows: boolean; mac: boolean };
  windows: { file: string; size: number } | null; mac: { file: string; size: number } | null;
};

export const downloadBase = () => (process.env.DESKTOP_DOWNLOAD_URL ?? "").replace(/\/+$/, "");

export async function latestRelease(): Promise<DesktopRelease | null> {
  const base = downloadBase();
  if (!base) return null;
  try {
    const r = await fetch(`${base}/desktop.json`, { cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return (await r.json()) as DesktopRelease;
  } catch { return null; }
}
