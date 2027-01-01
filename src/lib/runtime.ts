/**
 * Where this server runs: the hosted app (Cloudflare / Vercel / `pnpm dev`) or the desktop app's own server, started by
 * Electron with `APP_RUNTIME=desktop` next to a local Postgres (docs/18-desktop-offline.md §B2). Server-side only.
 */
export const isDesktop = () => process.env.APP_RUNTIME === "desktop";

/** A desktop app whose data reaches the website: straight on the business's database (setup D) or syncing to it (it has a
 * device token). AI assistants connect to the website, so they see this PC's data only then. Server-side only. */
export const desktopReachesWebsite = () => isDesktop() && (process.env.DESKTOP_SETUP === "direct" || !!process.env.DESKTOP_DEVICE_TOKEN);

/** A desktop app with its own copy of the data (offline, or syncing): what other counters did last may not be here yet. */
export const desktopKeepsOwnData = () => isDesktop() && process.env.DESKTOP_SETUP !== "direct";
