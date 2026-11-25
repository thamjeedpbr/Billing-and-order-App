/**
 * The tablet's database (docs/24 §3, tablet/bridge.ts) listens on a Unix socket inside the app's private folder, not
 * on a port other apps could reach. A connection string can't name a socket file for postgres.js, so the tablet host
 * sets DESKTOP_DB_SOCKET and every local client adds this to its options. Empty everywhere else.
 */
export const localSocket = (): { path?: string } => (process.env.DESKTOP_DB_SOCKET ? { path: process.env.DESKTOP_DB_SOCKET } : {});

/** One session is all that database has (PGlite): a pool of one, kept open. */
export const oneSession = (): { max?: number; idle_timeout?: number } => (process.env.DESKTOP_DB_SOCKET ? { max: 1, idle_timeout: 0 } : {});
