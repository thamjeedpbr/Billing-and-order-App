import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import * as schema from "../src/lib/db/schema";

/**
 * pnpm db:seed:users — idempotent. Creates DEMO staff logins for "Demo Chicken Stall":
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

async function main() {
  const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!;
  const client = postgres(url, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

  const biz = await db.query.businesses.findFirst({ where: eq(schema.businesses.name, "Demo Chicken Stall") });
  if (!biz) throw new Error("Demo business not found — run `pnpm db:seed` first.");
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

  for (const d of DUMMY_USERS) {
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
