import { cache } from "react";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const isWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

// docs/10 §1: on Cloudflare the connection string comes from the Hyperdrive binding (Supabase pooler, transaction mode → prepare:false).
// Locally / in scripts it comes from DATABASE_URL.
async function connectionString(): Promise<string> {
  if (isWorkers) {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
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

function make() {
  return drizzle(postgres(process.env.DATABASE_URL ?? "", poolOpts), { schema, casing: "snake_case" });
}
async function makeAsync() {
  return drizzle(postgres(await connectionString(), poolOpts), { schema, casing: "snake_case" });
}

let _shared: ReturnType<typeof make> | undefined;
/** Per-request on Workers (React cache() memoises within one render/request); process-wide singleton elsewhere. */
const perRequest = cache(() => makeAsync());

export async function getDb() {
  if (isWorkers) return perRequest();
  if (!_shared) _shared = process.env.DATABASE_URL ? make() : await makeAsync();
  return _shared;
}

export type Db = Awaited<ReturnType<typeof getDb>>;
export { schema };
