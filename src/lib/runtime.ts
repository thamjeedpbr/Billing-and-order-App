/**
 * Where this server runs: the hosted app (Cloudflare / Vercel / `pnpm dev`) or the desktop app's own server, started by
 * Electron with `APP_RUNTIME=desktop` next to a local Postgres (docs/18-desktop-offline.md §B2). Server-side only.
 */
export const isDesktop = () => process.env.APP_RUNTIME === "desktop";
