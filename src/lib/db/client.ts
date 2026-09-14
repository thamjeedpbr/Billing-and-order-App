import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

// docs/10 §1: on Cloudflare the connection string comes from the Hyperdrive binding (Supabase pooler, transaction mode → prepare:false).
// Locally / in scripts it comes from DATABASE_URL.
async function connectionString(): Promise<string> {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const { env } = await getCloudflareContext({ async: true });
  if (env.HYPERDRIVE) return env.HYPERDRIVE.connectionString;
  if (env.DATABASE_URL) return env.DATABASE_URL;
  throw new Error("No database configured: set the DATABASE_URL secret or a HYPERDRIVE binding");
}

let _db: ReturnType<typeof drizzle<typeof schema>> | undefined;

export async function getDb() {
  if (_db) return _db;
  const client = postgres(await connectionString(), { prepare: false, max: 5, idle_timeout: 20 });
  _db = drizzle(client, { schema, casing: "snake_case" });
  return _db;
}

export type Db = Awaited<ReturnType<typeof getDb>>;
export { schema };
