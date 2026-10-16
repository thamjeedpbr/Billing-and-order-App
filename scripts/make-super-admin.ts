import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { seedPermissionRegistry } from "../src/lib/services/provision";

/**
 * pnpm db:superadmin <supabase auth user id> — make that login the platform's super admin (docs/19 §9), on the control
 * database: the permission registry is brought up to date, and nothing else (no demo business, unlike `db:seed`).
 * Create the login first (Supabase › Authentication › Add user); a login of its own, not a business owner's, is best.
 */
async function main() {
  const authId = process.argv[2] ?? process.env.SEED_SUPER_ADMIN_AUTH_USER_ID;
  if (!authId || !/^[0-9a-f-]{36}$/i.test(authId)) throw new Error("Usage: pnpm db:superadmin <supabase auth user id (uuid)>");
  const client = postgres(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!, { prepare: false, max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema, casing: "snake_case" });
  await seedPermissionRegistry(db as never);
  const u = await db.query.users.findFirst({ where: eq(schema.users.authUserId, authId) });
  if (!u) await db.insert(schema.users).values({ authUserId: authId, businessId: null, username: "superadmin", firstName: "Super admin", isSuperAdmin: true });
  else if (!u.isSuperAdmin) await db.update(schema.users).set({ isSuperAdmin: true }).where(eq(schema.users.id, u.id));
  console.log(u ? (u.businessId ? `Existing user ${u.id} (also in business ${u.businessId}) is now super admin` : `User ${u.id} is super admin`) : "Super admin created");
  await client.end();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
