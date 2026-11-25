import "../src/lib/env/load";
import Module from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * pnpm platform:setup — the platform's starting records on a fresh control database (docs/19). Idempotent.
 *
 *   pnpm platform:setup --plans
 *       the permission registry, then the standard plans (matched by name: an existing plan is updated, never removed).
 *   pnpm platform:setup --test-company --owner-email you@example.com [--name "Owner name"]
 *       "Test Company (All access)": in the main database, on the internal "All access (internal)" plan, every module
 *       switched on, the owner an Admin. The owner's login is made in Supabase Auth (the password is asked twice,
 *       hidden — never on the command line). Then `pnpm demo:fill --business <id>` adds demo data.
 *
 * Needs DATABASE_URL, and for the login NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY of the SAME Supabase
 * project as the database.
 */
const resolve = (Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: typeof resolve })._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? path.join(__dirname, "stubs", "server-only.ts") : resolve.call(this, req, ...rest);
};

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

const ALL = ["kitchen", "printer", "delivery", "manufacturing", "lanes", "commissions", "repair", "used_devices", "rental", "ai", "ecommerce"];
const CLOUD = ["cloud"], DESKTOP = ["cloud", "offline_hub", "hub_sync", "per_pc", "direct"];

type PlanDef = {
  name: string; description: string; pricingStyle: "per_business" | "per_device" | "one_time"; price: number; period: "monthly" | "quarterly" | "yearly" | "none";
  devicesIncluded: number; extraDevicePrice: number; maxDevices: number | null; setups: string[]; modules: string[] | null;
  maxUsers: number | null; maxLocations: number | null; trialDays: number; updatesMonths?: number | null; isActive?: boolean;
};
// INR, for Indian businesses. Prices are a starting point: change them in Super admin › Plans.
const PLANS: PlanDef[] = [
  { name: "Starter", description: "One counter: billing, stock, customers, accounts and reports, with printers.", pricingStyle: "per_business", price: 499, period: "monthly",
    devicesIncluded: 1, extraDevicePrice: 199, maxDevices: 2, setups: CLOUD, modules: ["printer"], maxUsers: 2, maxLocations: 1, trialDays: 14 },
  { name: "Retail", description: "Shops and supermarkets: delivery, staff commissions and an online store.", pricingStyle: "per_business", price: 999, period: "monthly",
    devicesIncluded: 2, extraDevicePrice: 199, maxDevices: 5, setups: CLOUD, modules: ["printer", "delivery", "commissions", "ecommerce"], maxUsers: 5, maxLocations: 1, trialDays: 14 },
  { name: "Food & Meat", description: "Restaurants, meat and fish shops: kitchen / cutting stations, KDS, tokens and delivery.", pricingStyle: "per_business", price: 1499, period: "monthly",
    devicesIncluded: 3, extraDevicePrice: 249, maxDevices: 8, setups: CLOUD, modules: ["kitchen", "printer", "delivery", "commissions", "ecommerce"], maxUsers: 8, maxLocations: 2, trialDays: 14 },
  { name: "Mobile & Repair", description: "Mobile shops and repair centres: repair jobs, used phones by IMEI, rentals and commissions.", pricingStyle: "per_business", price: 1499, period: "monthly",
    devicesIncluded: 3, extraDevicePrice: 249, maxDevices: 8, setups: CLOUD, modules: ["repair", "used_devices", "rental", "printer", "commissions", "ecommerce"], maxUsers: 8, maxLocations: 2, trialDays: 14 },
  { name: "Business", description: "Growing businesses: every module except AI, several branches, and the offline desktop app.", pricingStyle: "per_business", price: 2999, period: "monthly",
    devicesIncluded: 5, extraDevicePrice: 299, maxDevices: 20, setups: DESKTOP, modules: ALL.filter((m) => m !== "ai"), maxUsers: 20, maxLocations: 5, trialDays: 14 },
  { name: "Business (yearly)", description: "Business, paid yearly — two months free.", pricingStyle: "per_business", price: 29990, period: "yearly",
    devicesIncluded: 5, extraDevicePrice: 2990, maxDevices: 20, setups: DESKTOP, modules: ALL.filter((m) => m !== "ai"), maxUsers: 20, maxLocations: 5, trialDays: 14 },
  { name: "Enterprise", description: "Everything, including AI assistants: no user or branch limits.", pricingStyle: "per_business", price: 5999, period: "monthly",
    devicesIncluded: 10, extraDevicePrice: 299, maxDevices: null, setups: DESKTOP, modules: null, maxUsers: null, maxLocations: null, trialDays: 14 },
  { name: "Desktop (one-time)", description: "Pay once per PC for the offline desktop app, with 12 months of updates.", pricingStyle: "one_time", price: 14999, period: "none",
    devicesIncluded: 1, extraDevicePrice: 9999, maxDevices: null, setups: ["offline_hub", "per_pc"], modules: ALL.filter((m) => m !== "ai" && m !== "ecommerce"), maxUsers: 10, maxLocations: 1, trialDays: 0, updatesMonths: 12 },
  // not for sale: the test company, and any company that must have everything while a feature is tried out
  { name: "All access (internal)", description: "Internal: every module, no limits, no charge. For testing — not for customers.", pricingStyle: "per_business", price: 0, period: "yearly",
    devicesIncluded: 50, extraDevicePrice: 0, maxDevices: null, setups: DESKTOP, modules: null, maxUsers: null, maxLocations: null, trialDays: 0, isActive: false },
];

function askHidden(prompt: string): Promise<string> {
  return new Promise((done) => {
    process.stdout.write(prompt);
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    rl.question("", (a) => { rl.close(); process.stdout.write("\n"); done(a); });
  });
}

async function main() {
  if (!args.includes("--plans") && !args.includes("--test-company")) throw new Error("Usage: pnpm platform:setup --plans | --test-company --owner-email you@example.com");
  const { eq } = await import("drizzle-orm");
  const s = await import("../src/lib/db/schema");
  const { getControlDb } = await import("../src/lib/db/client");
  const { seedPermissionRegistry } = await import("../src/lib/services/provision");
  const { countryById, DEFAULT_COUNTRY, newBusinessFields } = await import("../src/lib/countries");
  const db = await getControlDb();
  await seedPermissionRegistry(db as never);
  const india = (await db.select({ id: s.countries.id }).from(s.countries).where(eq(s.countries.code, "IN")))[0]?.id ?? null;

  // plans always: the test company needs its plan
  const ids: Record<string, number> = {};
  for (const [i, p] of PLANS.entries()) {
    const values = {
      name: p.name, description: p.description, countryId: india, pricingStyle: p.pricingStyle, price: p.price.toFixed(4), currency: "INR", period: p.period,
      devicesIncluded: p.devicesIncluded, extraDevicePrice: p.extraDevicePrice.toFixed(4), maxDevices: p.maxDevices, setups: p.setups,
      features: { ...(p.modules ? { modules: p.modules } : {}), maxUsers: p.maxUsers, maxLocations: p.maxLocations },
      trialDays: p.trialDays, updatesMonths: p.updatesMonths ?? null, isActive: p.isActive ?? true, sortOrder: (i + 1) * 10,
    };
    const [found] = await db.select({ id: s.plans.id }).from(s.plans).where(eq(s.plans.name, p.name));
    if (found) { await db.update(s.plans).set({ ...values, updatedAt: new Date() }).where(eq(s.plans.id, found.id)); ids[p.name] = found.id; }
    else ids[p.name] = (await db.insert(s.plans).values(values).returning({ id: s.plans.id }))[0]!.id;
    console.log(`${found ? "updated" : "created"} plan #${ids[p.name]} ${p.name}`);
  }
  if (!args.includes("--test-company")) return;

  const email = opt("owner-email")?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("--owner-email you@example.com is needed");
  const NAME = "Test Company (All access)";
  const { seedCompany, addToDirectory } = await import("../src/lib/services/tenants");
  const { normaliseEnabled } = await import("../src/lib/modules/registry");
  const country = countryById(india ?? -1) ?? DEFAULT_COUNTRY;

  let [biz] = await db.select().from(s.businesses).where(eq(s.businesses.name, NAME));
  if (!biz) {
    const [existing] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, email));
    if (existing) throw new Error(`${email} is already a user here — use another email for the test company's owner`);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed to create the login");
    const { createClient } = await import("@supabase/supabase-js");
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    let [auth] = await db.$client<{ id: string }[]>`select id::text from auth.users where lower(email) = ${email} limit 1`;
    if (!auth) {
      const p1 = await askHidden(`Password for ${email} (min 10 characters): `);
      if (p1.length < 10) throw new Error("Password too short — at least 10 characters");
      if ((await askHidden("Same password again: ")) !== p1) throw new Error("The two passwords don't match");
      const { data, error } = await sb.auth.admin.createUser({ email, password: p1, email_confirm: true });
      if (error || !data.user) throw new Error(`Couldn't create the login: ${error?.message}`);
      auth = { id: data.user.id };
      console.log(`login ${email} created`);
    } else console.log(`login ${email} exists — its password is left as it is`);

    biz = await db.transaction(async (tx) => {
      const [b] = await tx.insert(s.businesses).values({ name: NAME, ...newBusinessFields(country), shopType: "general", settings: { setup: "cloud" }, enabledModules: normaliseEnabled(Object.fromEntries(ALL.map((m) => [m, true]))) }).returning();
      await tx.insert(s.subscriptions).values({ businessId: b!.id, planId: ids["All access (internal)"]!, status: "active", periodEnd: new Date("2099-12-31T00:00:00Z"), devicesAllowed: 50, notes: "Internal test company" });
      await seedCompany(tx as never, { businessId: b!.id, name: NAME, shopName: "Test Shop", state: "Kerala", stateCode: "32", shopType: "general", countryId: country.id, owner: { authUserId: auth!.id, name: opt("name") ?? "Test Owner", email } });
      // seedCompany applies the shop type, which sets that type's modules — switch everything back on after it
      await tx.update(s.businesses).set({ enabledModules: normaliseEnabled(Object.fromEntries(ALL.map((m) => [m, true]))) }).where(eq(s.businesses.id, b!.id));
      return b!;
    });
    await addToDirectory(auth.id, biz.id);
    console.log(`created business #${biz.id} ${NAME} — owner ${email} (Admin)`);
  } else {
    // already there: make sure it still has everything
    await db.update(s.businesses).set({ enabledModules: normaliseEnabled(Object.fromEntries(ALL.map((m) => [m, true]))), updatedAt: new Date() }).where(eq(s.businesses.id, biz.id));
    console.log(`business #${biz.id} ${NAME} exists — every module switched on`);
  }
  console.log(`\nfill it with demo data:  pnpm demo:fill --business ${biz.id}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
