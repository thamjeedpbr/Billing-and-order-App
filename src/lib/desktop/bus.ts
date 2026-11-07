import "server-only";
import { EventEmitter } from "node:events";
import postgres from "postgres";

/**
 * Desktop app: the in-process stand-in for Supabase Realtime broadcast (lib/live.ts). One long-lived Node server, so
 * one emitter for the process — kept on globalThis because route bundles may load this module more than once.
 */
const g = globalThis as unknown as { __boLiveBus?: EventEmitter };
export const liveBus = (): EventEmitter => {
  if (!g.__boLiveBus) { g.__boLiveBus = new EventEmitter(); g.__boLiveBus.setMaxListeners(0); }
  return g.__boLiveBus;
};

/**
 * Setup D (docs/24 §2.3): several PCs share one database, so a "changed" ping must reach the other PCs' screens too —
 * Postgres LISTEN / NOTIFY on that database. One listening connection per app server; its own pings come back to it
 * as well, so publishing is only the NOTIFY. Topics are the same HMAC'd names; no data travels.
 */
const CHANNEL = "bo_live";
const gd = globalThis as unknown as { __boLiveDb?: Promise<postgres.Sql> };
function liveDb(): Promise<postgres.Sql> {
  gd.__boLiveDb ??= (async () => {
    const url = process.env.DATABASE_URL!;
    const tls = /[?&]sslmode=/.test(url) || /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? {} : { ssl: "require" as const };
    const sql = postgres(url, { prepare: false, max: 1, idle_timeout: 0, onnotice: () => {}, ...tls });
    await sql.listen(CHANNEL, (topic) => liveBus().emit(topic));
    return sql;
  })().catch((e) => { gd.__boLiveDb = undefined; throw e; });
  return gd.__boLiveDb;
}
/** Start listening (the live stream route calls it, so the first screen opened brings it up). */
export const listenShared = () => void liveDb().catch(() => { /* screens re-sync on focus; next stream retries */ });
export async function publishShared(topic: string) {
  try { await (await liveDb()).notify(CHANNEL, topic); } catch { /* screens re-sync on reconnect / focus */ }
}
