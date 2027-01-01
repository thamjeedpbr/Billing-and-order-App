/**
 * Bring a local database up to the current schema — every Drizzle migration, the custom SQL (functions, stock ledger
 * guards, RLS), the permission registry and this device's sync node. Idempotent. Used by the desktop app's boot.cjs
 * (scripts/desktop-boot.ts) and, in-process, by the tablet host (tablet/host.ts) — which is why it lives apart from
 * the command-line script.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import * as schema from "../src/lib/db/schema";
import { localSocket } from "../src/lib/db/local-socket";
import { seedPermissionRegistry } from "../src/lib/services/provision";
import { setNode } from "../src/lib/sync/node";

export const connect = (url: string) => postgres(url, { prepare: false, max: 1, onnotice: () => {}, ...localSocket() });
export const migrationsDir = () => process.env.DESKTOP_MIGRATIONS_DIR ?? path.join(process.cwd(), "drizzle");

export async function bootSchema(url: string, dir = migrationsDir(), node = process.env.DESKTOP_NODE) {
  const client = connect(url);
  try {
    const db = drizzle(client, { schema, casing: "snake_case" });
    // the RLS files grant to Supabase's role; locally it just has to exist
    await client.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if; end $$`);
    await migrate(db, { migrationsFolder: dir });
    for (const f of readdirSync(path.join(dir, "custom")).filter((f) => f.endsWith(".sql")).sort()) await client.unsafe(readFileSync(path.join(dir, "custom", f), "utf8"));
    await seedPermissionRegistry(db as never);
    if (node) await setNode(client, node);
    await client`delete from sync_closed`; // this PC was a counter for a while (docs/40 §5) and is set up to work here again
  } finally {
    await client.end();
  }
}
