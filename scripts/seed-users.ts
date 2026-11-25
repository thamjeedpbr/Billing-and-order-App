import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import * as schema from "../src/lib/db/schema";
import { effectiveModules } from "../src/lib/modules/registry";

/**
 * pnpm db:seed:users [--business <id>] — idempotent. Creates DEMO staff logins for "Demo Chicken Stall", or for the
 * business given (it must be in this database, not one of its own). A Technician login is added when the business's
 * plan and switches let it use repair. Each business needs its own SEED_DUMMY_DOMAIN: logins share one email space.
 * a Supabase Auth user (email + password, auto-confirmed) + app `users` row + role + location access.
 * Password for every demo account = SEED_DUMMY_PASSWORD (default "Demo@12345"). Never run against production.
 * Needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env.local. Run `pnpm db:seed` first.
 */
const DEMO_DOMAIN = process.env.SEED_DUMMY_DOMAIN ?? "demo.local";
const PASSWORD = process.env.SEED_DUMMY_PASSWORD ?? "Demo@12345";

const DUMMY_USERS = [
  { username: "owner", firstName: "Owner", lastName: "Demo", role: "Admin", mobile: "+919000000001" },
  { username: "manager", firstName: "Manu", lastName: "Manager", role: "Manager", mobile: "+919000000002" },
  { username: "cashier", firstName: "Cathy", lastName: "Cashier", role: "Cashier", mobile: "+919000000003", maxSalesDiscountPercent: "5" },
  { username: "cutter", firstName: "Kumar", lastName: "Cutter", role: "Cutter", mobile: "+919000000004" },
  { username: "store", firstName: "Sara", lastName: "Storekeeper", role: "Store keeper", mobile: "+919000000005" },
  { username: "accounts", firstName: "Anil", lastName: "Accountant", role: "Accountant", mobile: "+919000000006" },
  { username: "viewer", firstName: "Vijay", lastName: "Viewer", role: "Viewer", mobile: "+919000000007" },
] as const;
const TECHNICIAN = { username: "technician", firstName: "Tina", lastName: "Technician", role: "Technician", mobile: "+919000000008" } as const;
const args = process.argv.slice(2);
const businessArg = args.includes("--business") ? Number(args[args.indexOf("--business") + 1]) : null;

async function main() {
  const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!;
  const client = postgres(url, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

  if (businessArg !== null && !businessArg) throw new Error("Usage: pnpm db:seed:users [--business <id>]");
  const biz = await db.query.businesses.findFirst({ where: businessArg ? eq(schema.businesses.id, businessArg) : eq(schema.businesses.name, "Demo Chicken Stall") });
  if (!biz) throw new Error(businessArg ? `No business ${businessArg} in this database.` : "Demo business not found — run `pnpm db:seed` first.");
  if ((await db.select().from(schema.tenantDatabases).where(eq(schema.tenantDatabases.businessId, biz.id))).length) throw new Error(`"${biz.name}" keeps its data in a database of its own — add its staff in the app instead.`);
  const [plan] = await db.select({ features: schema.plans.features }).from(schema.subscriptions).innerJoin(schema.plans, eq(schema.plans.id, schema.subscriptions.planId)).where(eq(schema.subscriptions.businessId, biz.id));
  const repairOn = !!effectiveModules((biz.enabledModules ?? {}) as Record<string, boolean>, plan?.features.modules ?? null).repair;
  const staff = [...DUMMY_USERS, ...(repairOn ? [TECHNICIAN] : [])];
  const loc = await db.query.locations.findFirst({ where: eq(schema.locations.businessId, biz.id) });
  if (!loc) throw new Error("Demo location not found — run `pnpm db:seed` first.");

  // Look up existing auth users once so re-runs reuse them instead of failing on duplicate email.
  const existing = new Map<string, string>();
  for (let page = 1; ; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    data.users.forEach((u) => u.email && existing.set(u.email.toLowerCase(), u.id));
    if (data.users.length < 200) break;
  }

  for (const d of staff) {
    const email = `${d.username}@${DEMO_DOMAIN}`;
    let authId = existing.get(email);
    if (!authId) {
      const { data, error } = await sb.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { demo: true, username: d.username } });
      if (error) throw new Error(`createUser ${email}: ${error.message}`);
      authId = data.user.id;
    }

    let u = await db.query.users.findFirst({ where: eq(schema.users.authUserId, authId) });
    if (!u) {
      [u] = await db.insert(schema.users).values({
        authUserId: authId, businessId: biz.id, username: d.username, email, firstName: d.firstName, lastName: d.lastName, mobile: d.mobile,
        maxSalesDiscountPercent: "maxSalesDiscountPercent" in d ? d.maxSalesDiscountPercent : null, defaultLocationId: loc.id,
      }).returning();
    }
    if (u!.businessId !== biz.id) throw new Error(`${email} already belongs to another business — set SEED_DUMMY_DOMAIN to a domain of this business's own.`);
    await db.insert(schema.loginDirectory).values({ authUserId: authId, businessId: biz.id }).onConflictDoNothing();
    const role = await db.query.roles.findFirst({ where: sql`business_id = ${biz.id} and name = ${d.role} and deleted_at is null` });
    if (!role) throw new Error(`Role "${d.role}" missing — run \`pnpm db:seed\`.`);
    await db.insert(schema.userRoles).values({ userId: u!.id, roleId: role.id }).onConflictDoNothing();
    await db.insert(schema.userLocations).values({ userId: u!.id, locationId: loc.id }).onConflictDoNothing();
    if (d.role === "Cutter") {
      // Cutter works every location and lands on the first station's KDS (kitchen-orders.md §2, users.default_station_id)
      const locs = await db.query.locations.findMany({ where: sql`business_id = ${biz.id} and deleted_at is null` });
      for (const l of locs) await db.insert(schema.userLocations).values({ userId: u!.id, locationId: l.id }).onConflictDoNothing();
      const st = await db.query.kitchenStations.findFirst({ where: sql`location_id = ${loc.id} and is_active and deleted_at is null` });
      if (st) await db.update(schema.users).set({ defaultStationId: st.id }).where(eq(schema.users.id, u!.id));
    }
    console.log(`${d.role.padEnd(13)} ${email.padEnd(24)} user#${u!.id}`);
  }
  console.log(`\nPassword for all demo accounts: ${PASSWORD}`);
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
