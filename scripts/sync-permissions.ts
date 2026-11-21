import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/lib/db/schema";
import { seedPermissionRegistry } from "../src/lib/services/provision";

/**
 * pnpm db:permissions — after `pnpm db:migrate` / `db:custom` on a deploy: brings the control database's permission
 * registry to this version's PERMISSIONS (new keys, labels) and carries out PERMISSION_SPLITS (a retired key's holders
 * get its replacements). Idempotent; adds no demo data, unlike `db:seed`. Business databases get the same from
 * `db:migrate:tenants` (tenants.ts migrateTenant).
 */
async function main() {
  const client = postgres(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await seedPermissionRegistry(drizzle(client, { schema, casing: "snake_case" }) as never);
    console.log("permission registry up to date");
  } finally {
    await client.end({ timeout: 5 });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
