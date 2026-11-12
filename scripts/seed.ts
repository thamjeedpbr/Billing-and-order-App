import "../src/lib/env/load";
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS, DEFAULT_ROLES } from "../src/lib/auth/permissions";
import { provisionBusiness, seedPermissionRegistry } from "../src/lib/services/provision";
import { ensureWebNode } from "../src/lib/sync/node";
import { DEFAULT_COUNTRY, newBusinessFields } from "../src/lib/countries";

/**
 * pnpm db:seed — idempotent. Applies custom SQL (functions, RLS), seeds the permission registry,
 * creates a demo business + location + default roles, and links an admin user if SEED_ADMIN_AUTH_USER_ID is set
 * (create the auth user first in Supabase Studio → Authentication, then paste its UUID).
 */
async function main() {
  const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!;
  const client = postgres(url, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });

  for (const f of readdirSync("drizzle/custom").filter((f) => f.endsWith(".sql")).sort()) await client.unsafe(readFileSync(`drizzle/custom/${f}`, "utf8"));
  await ensureWebNode(client); // the website's database is sync node "W" (docs/18 §B3a)

  await seedPermissionRegistry(db as never);

  let biz = await db.query.businesses.findFirst({ where: eq(schema.businesses.name, "Demo Chicken Stall") });
  if (!biz) {
    [biz] = await db.insert(schema.businesses).values({
      name: "Demo Chicken Stall", ...newBusinessFields(DEFAULT_COUNTRY),
      enabledModules: { kitchen: true, printer: true, delivery: true, manufacturing: false, lanes: false, commissions: false },
      settings: { pos: { allow_overselling: true }, kitchen: { default_ready_minutes: 10, billing_mode: "counter_confirms", settle_tolerance: 5 } },
    }).returning();
  }
  const b = biz!;
  let loc = await db.query.locations.findFirst({ where: eq(schema.locations.businessId, b.id) });
  if (!loc) [loc] = await db.insert(schema.locations).values({ businessId: b.id, code: "KKD", name: "Kakkanad stall", state: "Kerala", stateCode: "32", country: "IN" }).returning();

  await provisionBusiness(db as never, b.id);

  const authId = process.env.SEED_ADMIN_AUTH_USER_ID;
  if (authId) {
    let u = await db.query.users.findFirst({ where: eq(schema.users.authUserId, authId) });
    if (!u) [u] = await db.insert(schema.users).values({ authUserId: authId, businessId: b.id, username: "owner", firstName: "Owner", defaultLocationId: loc!.id }).returning();
    const admin = await db.query.roles.findFirst({ where: sql`business_id = ${b.id} and name = 'Admin'` });
    await db.insert(schema.userRoles).values({ userId: u!.id, roleId: admin!.id }).onConflictDoNothing();
    await db.insert(schema.userLocations).values({ userId: u!.id, locationId: loc!.id }).onConflictDoNothing();
    console.log(`Linked admin user ${u!.id} to business ${b.id}`);
  } else {
    console.log("Set SEED_ADMIN_AUTH_USER_ID=<supabase auth uuid> to link an admin user.");
  }
  // the platform's super admin (docs/19 §9): no business of its own; create the auth user first, then paste its UUID
  const superId = process.env.SEED_SUPER_ADMIN_AUTH_USER_ID;
  if (superId) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.authUserId, superId) });
    if (!u) await db.insert(schema.users).values({ authUserId: superId, businessId: null, username: "superadmin", firstName: "Super admin", isSuperAdmin: true });
    else if (!u.isSuperAdmin) await db.update(schema.users).set({ isSuperAdmin: true }).where(eq(schema.users.id, u.id));
    console.log("Super admin linked");
  }
  console.log(`Seeded: business ${b.id} (${b.name}), location ${loc!.id}, ${PERMISSIONS.length} permissions, ${Object.keys(DEFAULT_ROLES).length} roles`);
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
