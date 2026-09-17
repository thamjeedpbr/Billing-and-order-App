import "../src/lib/env/load";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS, DEFAULT_ROLES } from "../src/lib/auth/permissions";
import { seedBusinessDefaults } from "../src/lib/services/seed-defaults";

/**
 * pnpm db:seed — idempotent. Applies custom SQL (functions, RLS), seeds the permission registry,
 * creates a demo business + location + default roles, and links an admin user if SEED_ADMIN_AUTH_USER_ID is set
 * (create the auth user first in Supabase Studio → Authentication, then paste its UUID).
 */
async function main() {
  const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!;
  const client = postgres(url, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });

  await client.unsafe(readFileSync("drizzle/custom/0001_functions_and_rls.sql", "utf8"));
  await client.unsafe(readFileSync("drizzle/custom/0002_stock.sql", "utf8"));
  await client.unsafe(readFileSync("drizzle/custom/0003_lockdown.sql", "utf8"));

  for (const [i, p] of PERMISSIONS.entries()) {
    const [module, ...rest] = p.key.split(".");
    await db.insert(schema.permissions).values({ key: p.key, module: module!, action: rest.join("."), label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i })
      .onConflictDoUpdate({ target: schema.permissions.key, set: { label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i } });
  }

  let biz = await db.query.businesses.findFirst({ where: eq(schema.businesses.name, "Demo Chicken Stall") });
  if (!biz) {
    [biz] = await db.insert(schema.businesses).values({
      name: "Demo Chicken Stall", taxLabel1: "GSTIN",
      enabledModules: { kitchen: true, printer: true, delivery: true, manufacturing: false, lanes: false, commissions: false },
      settings: { pos: { allow_overselling: true }, kitchen: { default_ready_minutes: 10, billing_mode: "counter_confirms", settle_tolerance: 5 } },
    }).returning();
  }
  const b = biz!;
  let loc = await db.query.locations.findFirst({ where: eq(schema.locations.businessId, b.id) });
  if (!loc) [loc] = await db.insert(schema.locations).values({ businessId: b.id, code: "KKD", name: "Kakkanad stall", state: "Kerala", stateCode: "32", country: "IN" }).returning();

  for (const docType of ["sale", "sales_order", "purchase", "sale_return", "purchase_return", "stock_adjustment", "stock_transfer", "production", "expense", "token"]) {
    const exists = await db.query.numberSequences.findFirst({ where: sql`business_id = ${b.id} and doc_type = ${docType}` });
    if (!exists) await db.insert(schema.numberSequences).values({
      businessId: b.id, docType, name: docType, isDefault: true,
      prefix: { sale: "INV-", sales_order: "SO-", purchase: "PUR-", sale_return: "CN-", purchase_return: "DN-", stock_adjustment: "ADJ-", stock_transfer: "TR-", production: "PR-", expense: "EXP-", token: "" }[docType] ?? "",
      pattern: docType === "token" ? "{seq}" : "{prefix}{fy}-{seq}", seqPadding: docType === "token" ? 3 : 4,
      resetPeriod: docType === "token" ? "daily" : "fy",
    });
  }

  await seedBusinessDefaults(db as never, b.id);

  for (const [name, pick] of Object.entries(DEFAULT_ROLES)) {
    let role = await db.query.roles.findFirst({ where: sql`business_id = ${b.id} and name = ${name} and deleted_at is null` });
    if (!role) [role] = await db.insert(schema.roles).values({ businessId: b.id, name, isSystem: name === "Admin" }).returning();
    if (name === "Admin") continue;
    const keys = PERMISSIONS.map((p) => p.key).filter(pick);
    if (keys.length) await db.insert(schema.rolePermissions).values(keys.map((k) => ({ roleId: role!.id, permissionKey: k }))).onConflictDoNothing();
  }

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
  console.log(`Seeded: business ${b.id} (${b.name}), location ${loc!.id}, ${PERMISSIONS.length} permissions, ${Object.keys(DEFAULT_ROLES).length} roles`);
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
