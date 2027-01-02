import { getCloudflareContext } from "@opennextjs/cloudflare";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { localSocket, oneSession } from "./local-socket";
import { withLogFrames } from "./log-frame";
import { limitSql, queryTimeoutMs } from "./query-limit";

const isWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

// docs/10 §1: on Cloudflare the connection string comes from the Hyperdrive binding (Supabase pooler, transaction mode → prepare:false).
// Locally / in scripts it comes from DATABASE_URL.
async function connectionString(): Promise<string> {
  if (isWorkers) {
    const { env } = await getCloudflareContext({ async: true });
    if (env.HYPERDRIVE) return env.HYPERDRIVE.connectionString;   // pooled at the edge (docs/10 §1)
    if (env.DATABASE_URL) return env.DATABASE_URL;
  }
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  throw new Error("No database configured: set the DATABASE_URL secret or a HYPERDRIVE binding");
}

// Serverless (Vercel): the process is per-instance and many run at once, so keep each one's share of the
// Supavisor pool small. Workers: sockets belong to the request that opened them, so one client per request.
// Node (dev/scripts): one long-lived process, a small shared pool is fine.
const isServerless = !isWorkers && !!process.env.VERCEL;
const poolOpts = {
  prepare: false,                                          // transaction-mode pooler: no prepared statements (docs/10 §1)
  max: isWorkers ? 1 : isServerless ? 2 : 5,
  idle_timeout: isWorkers ? 5 : isServerless ? 10 : 20,
  connect_timeout: 10,
} as const;
// a business's own database (docs/20): fewer connections each — there may be many of them in one process
const tenantPoolOpts = { ...poolOpts, max: isWorkers ? 1 : 2, idle_timeout: isWorkers ? 5 : 30 } as const;

// every client's transactions hold their system-log lines until they commit (log-frame.ts, docs/29 §3)
// every statement has a time limit (query-limit.ts): a stalled one fails, and its pool is closed so the next
// getDb() opens a fresh one instead of queueing behind connections that will never answer
const connect = (url: string, opts: postgres.Options<Record<string, never>> = poolOpts, onStall: () => void = () => {}) => {
  const raw = postgres(url, opts);
  let closed = false;
  return limitSql(raw, {
    ms: queryTimeoutMs(),
    onStall: () => {
      if (closed) return;
      closed = true;
      console.warn(`[db] a query didn't answer within ${queryTimeoutMs()} ms; opening new connections`);
      onStall();
      void raw.end({ timeout: 5 }).catch(() => {});
    },
  });
};
type Client = ReturnType<typeof connect>;
const toDb = (client: Client) => withLogFrames(drizzle(client, { schema, casing: "snake_case" }));
export type Db = ReturnType<typeof toDb>;
const make = (...a: Parameters<typeof connect>): Db => toDb(connect(...a));

// Node: one pool per database for the whole process, kept on globalThis. Next builds pages and route handlers as
// separate bundles, each with its own copy of this module, so a pool in a module variable existed twice: 2 × 5 a copy
// of the app, 20 for the two on the VPS, over the 15 Supabase's session pooler allows (EMAXCONNSESSION,
// deploy/vps/PERFORMANCE.md finding 15). Only the connections are shared: each bundle wraps them in its own Drizzle
// client, because withLogFrames() follows transactions in that bundle's log-frame.ts.
// Both maps are keyed by address; control and business databases have different pool sizes, so they stay apart.
type Pools = { control: Map<string, Client>; byUrl: Map<string, Client> };
const pools: Pools = ((globalThis as { __boDbPools?: Pools }).__boDbPools ??= { control: new Map(), byUrl: new Map() });
let controlUrl: string | undefined; // read once, as the control database never changes while the app runs
const wrapped = new WeakMap<Client, Db>();
function dbOf(client: Client): Db {
  let db = wrapped.get(client);
  if (!db) wrapped.set(client, (db = toDb(client)));
  return db;
}

// Workers: a request's clients hang off OpenNext's per-request context ({ env, ctx, cf }: a new object for every
// fetch, kept in its AsyncLocalStorage), so pages, route handlers and server actions all reuse one client per database.
// Not React cache(): it memoises only inside an RSC render, so route handlers and server actions opened a new client
// (and connection) on every getDb() — 5 calls → 5 clients, one /api/cron tick → 31 (measured 2026-11-24,
// deploy/vps/PERFORMANCE.md finding 6). The WeakMap holds nothing past the request: its key is the request's context.
type RequestDbs = { control?: Promise<Db>; tenants: Map<string, Db> };
const requestDbs = new WeakMap<object, RequestDbs>();
function requestStore(): RequestDbs {
  const ctx = getCloudflareContext();
  let r = requestDbs.get(ctx);
  if (!r) requestDbs.set(ctx, (r = { tenants: new Map() }));
  return r;
}
/** Per-request on Workers; a failed connect isn't kept, so the next call in the request tries again. */
function perRequest(): Promise<Db> {
  const r = requestStore();
  const p: Promise<Db> = (r.control ??= connectionString().then((url) => make(url, poolOpts, () => { if (r.control === p) r.control = undefined; })).catch((e) => { r.control = undefined; throw e; }));
  return p;
}

/**
 * The control database (docs/20): logins, the business directory, plans, subscriptions, licences — and the data of
 * every business that has no database of its own yet. Also the only database of the desktop app.
 */
export async function getControlDb(): Promise<Db> {
  if (isWorkers) return perRequest();
  const url = (controlUrl ??= process.env.DATABASE_URL ?? (await connectionString()));
  let client = pools.control.get(url);
  if (!client) {
    // desktop on setup D (docs/24 §2): the business's own database over the internet — TLS, unless it says otherwise
    // a tablet (docs/24 §3): PGlite behind a Unix socket — one session, so one connection, kept open
    const forget = () => { if (pools.control.get(url) === made) pools.control.delete(url); };
    const made: Client = isDirectDesktop() && !/[?&]sslmode=/.test(url) && !/@(localhost|127\.0\.0\.1)[:/]/.test(url) ? connect(url, { ...poolOpts, ssl: "require" }, forget) : connect(url, { ...poolOpts, ...localSocket(), ...oneSession() }, forget);
    pools.control.set(url, (client = made));
  }
  return dbOf(client);
}
/** The desktop app working straight on the business's own (shared) database — setup D. */
export const isDirectDesktop = () => process.env.APP_RUNTIME === "desktop" && process.env.DESKTOP_SETUP === "direct";

// Businesses' own databases and log databases (docs/20, docs/29): one client per address — per request on Workers,
// per process elsewhere.
export function dbAt(url: string): Db {
  // TLS to a business's database unless it is on this machine or the address says (?sslmode=…)
  const local = /\/\/[^/@]*@?(localhost|127\.0\.0\.1)[:/]/.test(url);
  const opts = { ...tenantPoolOpts, ...(local || /[?&]sslmode=/.test(url) ? {} : { ssl: "require" as const }) };
  if (isWorkers) {
    const m = requestStore().tenants;
    let db = m.get(url);
    if (!db) {
      const made: Db = make(url, opts, () => { if (m.get(url) === made) m.delete(url); });
      m.set(url, (db = made));
    }
    return db;
  }
  let client = pools.byUrl.get(url);
  if (!client) {
    const made: Client = connect(url, opts, () => { if (pools.byUrl.get(url) === made) pools.byUrl.delete(url); });
    pools.byUrl.set(url, (client = made));
  }
  return dbOf(client);
}

/**
 * The database for this request: the business's own database when it has one (lib/db/tenant.ts decides which
 * business), else the control database. Throws TenantUnavailableError while that database can't be used (offline-only
 * business, being set up or updated) — the app layout shows that as a friendly screen.
 */
export async function getDb(): Promise<Db> {
  if (process.env.APP_RUNTIME === "desktop") return getControlDb();
  const { currentTenant, unavailableNow } = await import("./tenant");
  const t = await currentTenant();
  const unavailable = await unavailableNow(t);
  if (unavailable) throw unavailable;
  if (!t) return getControlDb();
  return dbAt(t.url!);
}

export { schema };
