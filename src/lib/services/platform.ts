"use server";
import { revalidatePath } from "next/cache";
import { forgetRequestCache } from "@/lib/request-cache";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { createClient } from "@supabase/supabase-js";
import { getControlDb, getDb } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import * as s from "@/lib/db/schema";
import { AppError, superAction } from "@/lib/actions";
import { pingSync } from "@/lib/sync/ping";
import { IMPERSONATE_COOKIE, impersonationToken, realAuthUserId, requireSuperAdmin } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { companyPrice, DEFAULT_LOCATIONS, extendPeriod, planLocations, subscriptionState } from "@/lib/platform/subscription";
import { addToDirectory, changeTenantAddress, checkDatabase, checkDeviceLogin, checkSameBusiness, createBusinessInDatabase, markTenant, migrateTenant, recordTenant, seedCompany, setDeviceAddress } from "./tenants";
import { OPTIONAL_MODULES, SETUPS, allowedSetups } from "@/lib/platform/constants";
import { sendState, syncingPcs } from "@/lib/platform/running-setup";
import { SHOP_TYPE_KEYS } from "@/lib/modules/shop-types";
import { allowedModules, isModuleKey, normaliseEnabled, withRequired, type ModuleOverrides } from "@/lib/modules/registry";
import { companyLimit } from "@/lib/platform/deployment";
import { cookies, headers } from "next/headers";
import { countryById, DEFAULT_COUNTRY, newBusinessFields } from "@/lib/countries";
import { logPlatform } from "@/lib/db/log";
import { companyDetailsSchema } from "@/lib/platform/company-details";
import { detailsOnPcs, saveCompanyDetailsIn } from "./company-details";
import { checkSubdomain, setAddressesTx } from "./business-addresses";
import { forgetCompanyOrigins } from "@/lib/company-origin";

/**
 * Super admin (docs/19): plans, businesses and their subscriptions, payments recorded by hand. Platform-wide — these
 * queries are not scoped to one business, and only `users.is_super_admin` reaches them (superAction / requireSuperAdmin).
 * Plan changes are logged under business 0 (the platform); subscription changes under the business itself.
 */


const int = (min = 0) => z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(min).nullable());
const planSchema = z.object({
  id: int(1),
  name: z.string().trim().min(2, "Enter a name"),
  description: z.string().trim().nullable().default(null),
  pricingStyle: z.enum(["per_business", "per_device", "one_time"]),
  price: z.coerce.number().min(0),
  currency: z.string().trim().length(3).default("INR"),
  countryId: z.coerce.number().int().positive().nullable().default(null).refine((v) => v == null || !!countryById(v), "Unknown country"),
  period: z.enum(["monthly", "quarterly", "yearly", "none"]),
  devicesIncluded: z.coerce.number().int().min(0).default(1),
  extraDevicePrice: z.coerce.number().min(0).default(0),
  maxDevices: int(1),
  setups: z.array(z.enum(SETUPS)).min(1, "Pick at least one setup"),
  modules: z.array(z.enum(OPTIONAL_MODULES)).nullable().default(null),
  maxUsers: int(1), maxLocations: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(DEFAULT_LOCATIONS, `At least ${DEFAULT_LOCATIONS}: every company can have ${DEFAULT_LOCATIONS} locations`).nullable()),
  trialDays: z.coerce.number().int().min(0).default(0),
  checkinDays: z.coerce.number().int().min(1).default(30),
  graceDays: z.coerce.number().int().min(0).default(15),
  offlineLicenceDays: z.coerce.number().int().min(1).default(365),
  updatesMonths: int(1),
  isActive: z.boolean().default(true),
}).refine((p) => (p.pricingStyle === "one_time") === (p.period === "none"), { path: ["period"], message: "One-time plans have no period; subscriptions need one" });
export type PlanInput = z.input<typeof planSchema>;

export const savePlan = superAction({
  schema: planSchema,
  run: async ({ id, modules, maxUsers, maxLocations, price, extraDevicePrice, ...p }, session) => {
    const db = await getControlDb();
    const values = { ...p, price: new Decimal(price).toFixed(4), extraDevicePrice: new Decimal(extraDevicePrice).toFixed(4), features: { ...(modules ? { modules } : {}), maxUsers, maxLocations } };
    const planId = await db.transaction(async (tx) => {
      let pid = id;
      if (id) await tx.update(s.plans).set({ ...values, updatedAt: new Date() }).where(eq(s.plans.id, id));
      else pid = (await tx.insert(s.plans).values(values).returning({ id: s.plans.id }))[0]!.id;
      await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "plan", entityId: pid!, action: id ? "updated" : "created", changes: { name: p.name, price: values.price, period: p.period } });
      return pid!;
    });
    revalidatePath("/admin", "layout");
    return { id: planId };
  },
});

export async function listPlans() {
  await requireSuperAdmin();
  const db = await getControlDb();
  return db.select({ p: s.plans, businesses: sql<number>`(select count(*)::int from subscriptions x where x.plan_id = plans.id)` }).from(s.plans).orderBy(asc(s.plans.sortOrder), asc(s.plans.id));
}

export async function getPlan(id: number) {
  await requireSuperAdmin();
  const db = await getControlDb();
  return (await db.select().from(s.plans).where(eq(s.plans.id, id)))[0] ?? null;
}

/** How many companies this installation may hold (its signed deployment licence) and how many it has. */
export async function companyCapacity() {
  await requireSuperAdmin();
  const h = await headers();
  const limit = await companyLimit(h.get("x-forwarded-host") ?? h.get("host"));
  const [{ n }] = (await (await getControlDb()).execute<{ n: number }>(sql`select count(*)::int as n from businesses`)) as unknown as [{ n: number }];
  return { ...limit, used: Number(n), full: limit.max != null && Number(n) >= limit.max };
}

type Usage = { users: number; locations: number; shopNames: string | null; lastSale: string | null; salesThisMonth: number };
const NO_USAGE: Usage = { users: 0, locations: 0, shopNames: null, lastSale: null, salesThisMonth: 0 };

export type AdminUser = { id: number; name: string; username: string; email: string | null; isActive: boolean; allowLogin: boolean; lastLoginAt: string | null; hasLogin: boolean; roles: string; isOwner: boolean };

/** A company's shop: `on` is Super admin's switch, `isActive` the company's own. */
export type AdminShop = { id: number; name: string; code: string | null; city: string | null; on: boolean; isActive: boolean; lastSale: string | null };

export async function getBusinessAdmin(id: number) {
  await requireSuperAdmin();
  const db = await getControlDb();
  // independent lookups at once (one round trip of waiting instead of four)
  const [[b], [sub], payments, [tenant]] = await Promise.all([
    db.select().from(s.businesses).where(eq(s.businesses.id, id)),
    db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, id)),
    db.select({ p: s.subscriptionPayments, by: s.users.firstName }).from(s.subscriptionPayments).innerJoin(s.subscriptions, eq(s.subscriptions.id, s.subscriptionPayments.subscriptionId))
      .leftJoin(s.users, eq(s.users.id, s.subscriptionPayments.recordedBy)).where(eq(s.subscriptions.businessId, id)).orderBy(desc(s.subscriptionPayments.paidAt)),
    db.select({ kind: s.tenantDatabases.kind, status: s.tenantDatabases.status, host: s.tenantDatabases.host, deviceHost: s.tenantDatabases.deviceHost, schemaVersion: s.tenantDatabases.schemaVersion, lastError: s.tenantDatabases.lastError }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, id)),
  ]);
  if (!b) return null;
  // usage and owners come from wherever the business's data is: its own database, or this one (docs/20)
  const fromData = async () => {
    const data = await getDb();
    const [usage] = await data.execute<Usage>(sql`select
      (select count(*)::int from users u where u.business_id = ${id} and u.deleted_at is null and u.is_active and u.allow_login) as users,
      (select count(*)::int from locations l where l.business_id = ${id} and l.deleted_at is null) as locations,
      (select string_agg(l.name, ', ' order by l.id) from locations l where l.business_id = ${id} and l.deleted_at is null) as "shopNames",
      (select max(d.created_at) from documents d where d.business_id = ${id} and d.type = 'sale' and d.status = 'final') as "lastSale",
      (select count(*)::int from documents d where d.business_id = ${id} and d.type = 'sale' and d.status = 'final' and d.doc_date >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') as "salesThisMonth"`);
    const users = await data.execute<AdminUser>(sql`
      select u.id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, u.username, u.email, u.is_active as "isActive", u.allow_login as "allowLogin",
             u.last_login_at as "lastLoginAt", (u.auth_user_id is not null) as "hasLogin",
             coalesce((select string_agg(r.name, ', ' order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id), '') as roles,
             exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system) as "isOwner"
      from users u where u.business_id = ${id} and u.deleted_at is null and not u.is_super_admin
      order by "isOwner" desc, u.is_active desc, u.first_name`);
    const shops = await data.execute<AdminShop>(sql`
      select l.id::int as id, l.name, l.code, l.city, not l.switched_off as "on", l.is_active as "isActive",
             (select max(d.doc_date)::text from documents d where d.business_id = ${id} and d.location_id = l.id and d.type = 'sale' and d.status = 'final') as "lastSale"
      from locations l where l.business_id = ${id} and l.deleted_at is null order by l.id`);
    return { usage: usage ?? NO_USAGE, shops: [...shops], users: [...users].map((u) => ({ ...u, id: Number(u.id) })) };
  };
  const data = await withBusiness(tenant ? id : null, fromData).catch(() => ({ usage: NO_USAGE, shops: [] as AdminShop[], users: [] as AdminUser[], unreadable: true }));
  return {
    business: b, subscription: sub?.sub ?? null, plan: sub?.plan ?? null, payments, usage: data.usage, shops: data.shops, users: data.users, usersUnreadable: "unreadable" in data, tenant: tenant ?? null,
    state: subscriptionState(sub ? { status: sub.sub.status, periodEnd: sub.sub.periodEnd, moduleOverrides: sub.sub.moduleOverrides } : null, sub ? { name: sub.plan.name, graceDays: sub.plan.graceDays, features: sub.plan.features } : null),
  };
}

/** Put a business on a plan: as a trial (plan's trial days), or with an end date (the first payment usually follows). */
export const assignPlan = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), planId: z.coerce.number().int(), start: z.enum(["trial", "until"]), until: z.string().nullable().default(null), devicesAllowed: int(0) }),
  run: async ({ businessId, planId, start, until, devicesAllowed }, session) => {
    const db = await getControlDb();
    const plan = (await db.select().from(s.plans).where(eq(s.plans.id, planId)))[0];
    if (!plan) throw new AppError("Plan not found", "planId");
    if (!(await db.select({ id: s.businesses.id }).from(s.businesses).where(eq(s.businesses.id, businessId)))[0]) throw new AppError("Business not found");
    if (start === "trial" && plan.trialDays <= 0) throw new AppError("This plan has no trial — set an end date instead", "start");
    const periodEnd = start === "trial" ? new Date(Date.now() + plan.trialDays * 86400_000) : until ? new Date(`${until}T23:59:59`) : plan.period === "none" ? null : new Date();
    const values = { planId, status: start === "trial" ? "trial" : "active", periodStart: new Date(), periodEnd, devicesAllowed: devicesAllowed ?? plan.devicesIncluded, updatesUntil: plan.updatesMonths ? extendPeriod(null, "monthly", plan.updatesMonths) : null, updatedAt: new Date() };
    const row = await db.transaction(async (tx) => {
      // a suspended or cancelled business stays so: changing its plan is not reactivating it (that is its own action)
      const [cur] = await tx.select({ status: s.subscriptions.status }).from(s.subscriptions).where(eq(s.subscriptions.businessId, businessId)).for("update");
      // a custom price was agreed for the old plan: a different plan starts from its own price again
      const [was] = await tx.select({ planId: s.subscriptions.planId, moduleOverrides: s.subscriptions.moduleOverrides }).from(s.subscriptions).where(eq(s.subscriptions.businessId, businessId));
      const kept = { ...(was?.moduleOverrides ?? {}) };
      delete kept.locationPrice; delete kept.locationsIncluded; // the price per shop too
      const fresh = was && was.planId !== planId ? { customPrice: null, customPeriod: null, priceNote: null, moduleOverrides: kept } : {};
      const set = { ...(cur && (cur.status === "suspended" || cur.status === "cancelled") ? { ...values, status: cur.status } : values), ...fresh };
      const [r] = await tx.insert(s.subscriptions).values({ businessId, ...values })
        .onConflictDoUpdate({ target: s.subscriptions.businessId, set }).returning({ id: s.subscriptions.id });
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "subscription", entityId: r!.id, action: "plan_assigned", changes: { plan: plan.name, start, periodEnd } });
      return r!;
    });
    revalidatePath("/admin", "layout");
    return { id: row.id };
  },
});

/**
 * docs/19 §3: what one company pays, when it differs from its plan — a discount, a yearly deal. Blank price = the plan's
 * price; blank period = the plan's period. Payments then extend by this period, and the amount suggested is this price.
 */
export const setCompanyPrice = superAction({
  schema: z.object({
    subscriptionId: z.coerce.number().int(),
    price: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0, "Price can't be below zero").nullable()),
    period: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["monthly", "quarterly", "yearly"]).nullable()),
    note: z.string().trim().max(200).nullable().default(null),
  }),
  run: async ({ subscriptionId, price, period, note }, session) => {
    const db = await getControlDb();
    const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.id, subscriptionId));
    if (!row) throw new AppError("Subscription not found");
    if (period && row.plan.period === "none") throw new AppError("A one-time plan has no period — only its price can change", "period");
    const values = { customPrice: price == null ? null : new Decimal(price).toFixed(4), customPeriod: period === row.plan.period ? null : period, priceNote: note || null };
    await db.transaction(async (tx) => {
      await tx.update(s.subscriptions).set({ ...values, updatedAt: new Date() }).where(eq(s.subscriptions.id, subscriptionId));
      await logPlatform(tx, { businessId: row.sub.businessId, userId: session.user.id, entity: "subscription", entityId: subscriptionId, action: "price_changed", changes: { price: values.customPrice ?? "plan", period: values.customPeriod ?? "plan", note: values.priceNote } });
    });
    revalidatePath("/admin", "layout");
    return companyPrice(row.plan, { ...values, moduleOverrides: row.sub.moduleOverrides });
  },
});

/**
 * docs/19 §13: give one company a module its plan doesn't include, or take away one it does. `modules` is the full list
 * the company may use; what is stored is the difference from the plan, so a later change to the plan still reaches it.
 * A module given to it here is switched on in its own settings too, so it shows straight away.
 */
export const setCompanyModules = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), modules: z.array(z.enum(OPTIONAL_MODULES)) }),
  run: async ({ businessId, modules }, session) => {
    const db = await getControlDb();
    const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId));
    if (!row) throw new AppError("Put the company on a plan first — without one it has every module");
    const chosen = new Set(modules.flatMap((m) => withRequired(m)));
    const inPlan: readonly string[] = row.plan.features.modules ?? OPTIONAL_MODULES;
    const overrides: ModuleOverrides = { add: [...chosen].filter((m) => !inPlan.includes(m)), remove: inPlan.filter((m) => isModuleKey(m) && !chosen.has(m)) };
    // the same column keeps the company's setup changes and location limit (setCompanySetup, setCompanyLocations): keep them
    const stored: ModuleOverrides = { ...(row.sub.moduleOverrides ?? {}), ...overrides };
    const before = new Set(allowedModules(row.plan.features.modules ?? null, row.sub.moduleOverrides) ?? OPTIONAL_MODULES);
    await db.transaction(async (tx) => {
      await tx.update(s.subscriptions).set({ moduleOverrides: stored, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "subscription", entityId: row.sub.id, action: "modules_changed", changes: { ...overrides } });
    });
    const given = [...chosen].filter((m) => !before.has(m));
    if (given.length) {
      const [tenant] = await db.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
      // an offline-only company keeps its switches on its PCs; it switches the module on there
      if (tenant?.kind !== "offline") await withBusiness(tenant ? businessId : null, async () => {
        const data = await getDb();
        const [b] = await data.select({ m: s.businesses.enabledModules }).from(s.businesses).where(eq(s.businesses.id, businessId));
        const on = { ...((b?.m ?? {}) as Record<string, boolean>), ...Object.fromEntries(given.map((m) => [m, true])) };
        await data.update(s.businesses).set({ enabledModules: normaliseEnabled(on), updatedAt: new Date() }).where(eq(s.businesses.id, businessId));
      });
    }
    revalidatePath("/admin", "layout");
    return { added: overrides.add!.length, removed: overrides.remove!.length };
  },
});

/**
 * docs/19 §14: one company's shops — how many it may have (blank = what its plan gives, at least DEFAULT_LOCATIONS), what
 * each costs per period on top of its price (blank = nothing) and how many that price already covers. What isn't sent is
 * left as it is. A limit below what it already has closes nothing: it only can't add more.
 */
const shopCount = (min: number, tooFew: string) => z.preprocess((v) => (v === "" || v === null ? null : v), z.coerce.number({ error: "Enter a number" }).int("Enter a whole number").min(min, tooFew).max(1000, "At most 1000 locations").nullable().optional());
export const setCompanyLocations = superAction({
  schema: z.object({
    businessId: z.coerce.number().int(),
    max: shopCount(1, "At least 1 location"),
    price: z.preprocess((v) => (v === "" || v === null ? null : v), z.coerce.number({ error: "Enter a number" }).min(0, "Price can't be below zero").max(1e9, "That price is too high").nullable().optional()),
    included: shopCount(0, "Can't be below zero"),
  }),
  run: async ({ businessId, max, price, included }, session) => {
    const db = await getControlDb();
    const done = await db.transaction(async (tx) => {
      const [sub] = await tx.select().from(s.subscriptions).where(eq(s.subscriptions.businessId, businessId)).for("update");
      if (!sub) throw new AppError("Put the company on a plan first, then set its locations");
      const [plan] = await tx.select().from(s.plans).where(eq(s.plans.id, sub.planId));
      const was = sub.moduleOverrides ?? {};
      const next: ModuleOverrides = { ...was };
      const put = <K extends "maxLocations" | "locationPrice" | "locationsIncluded">(k: K, v: ModuleOverrides[K] | null | undefined) => { if (v === null) delete next[k]; else if (v !== undefined) next[k] = v; };
      put("maxLocations", max);
      // 0 = no price per shop, the same as blank
      put("locationPrice", price === undefined ? undefined : price ? new Decimal(price).toFixed(2) : null);
      put("locationsIncluded", included);
      if (next.locationPrice == null) delete next.locationsIncluded;
      await tx.update(s.subscriptions).set({ moduleOverrides: next, updatedAt: new Date() }).where(eq(s.subscriptions.id, sub.id));
      const log = (action: string, changes: Record<string, unknown>) => logPlatform(tx, { businessId, userId: session.user.id, entity: "subscription", entityId: sub.id, action, changes });
      if (was.maxLocations !== next.maxLocations) await log("locations_changed", { from: was.maxLocations ?? "plan", to: next.maxLocations ?? "plan" });
      if (was.locationPrice !== next.locationPrice || was.locationsIncluded !== next.locationsIncluded) await log("location_price_changed", { from: was.locationPrice ?? null, to: next.locationPrice ?? null, included: next.locationsIncluded ?? null });
      return { limit: next.maxLocations ?? planLocations(plan?.features), pays: companyPrice(plan!, { ...sub, moduleOverrides: next }) };
    });
    revalidatePath("/admin", "layout");
    return done;
  },
});

/** Where a company's shops can be changed from here: its own database or this one; an offline-only company's are on its PCs. */
async function shopsOf(businessId: number) {
  const db = await getControlDb();
  const [b] = await db.select({ id: s.businesses.id, countryId: s.businesses.countryId }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b) throw new AppError("Business not found");
  const [t] = await db.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
  if (t?.kind === "offline") throw new AppError("This company works only on its own PCs — its shops are managed there (Settings › Locations)");
  const [sub] = await db.select({ overrides: s.subscriptions.moduleOverrides, features: s.plans.features }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId));
  return { scoped: t ? businessId : null, country: countryById(b.countryId) ?? DEFAULT_COUNTRY, limit: sub?.overrides?.maxLocations ?? planLocations(sub?.features) };
}

/** docs/19 §14: add a shop to a company from Super admin. Its address, phone and the rest are filled in by the company. */
export const addCompanyShop = superAction({
  schema: z.object({
    businessId: z.coerce.number().int(), name: z.string().trim().min(2, "Enter the shop's name").max(120), code: z.string().trim().max(20).default(""),
    city: z.string().trim().max(80).default(""), state: z.string().trim().max(80).default(""), stateCode: z.string().trim().regex(/^\d{2}$/, "2 digits").or(z.literal("")).default(""),
  }),
  run: async ({ businessId, name, code, city, state, stateCode }, session) => {
    const { scoped, country, limit } = await shopsOf(businessId);
    const id = await inBusiness(scoped, async () => (await getDb()).transaction(async (tx) => {
      // the same lock and count as the company adding one itself (crud/configs locations.guardInsert)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plan_shops'), ${businessId}::int)`);
      const have = await tx.select({ name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt)));
      if (have.length >= limit) throw new AppError(`This company may have ${limit} location${limit === 1 ? "" : "s"} and has ${have.length}. Raise the number first.`, "name");
      if (have.some((l) => l.name.trim().toLowerCase() === name.toLowerCase())) throw new AppError("It already has a shop with this name", "name");
      const [l] = await tx.insert(s.locations).values({ businessId, name, code: code || name.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "SHOP", city: city || null, state: state || null, stateCode: country.code === "IN" ? stateCode || null : null, country: country.code }).returning({ id: s.locations.id });
      return l!.id;
    }));
    await audit(businessId, session.user.id, "location", id, "added_by_admin", { name });
    pingSync(businessId);
    revalidatePath("/admin", "layout");
    return { id };
  },
});

/**
 * docs/19 §14: turn one shop of a company off, or on again. Off = no new bills, orders, jobs or purchases in it
 * (numbering.ts assertShopOn); its records stay, and it can still be emptied (transfers, returns). The company can't turn
 * it on itself, and its PCs get it with their next sync. The last shop still on can't be turned off: that is "Switch off"
 * for the whole business.
 */
export const setCompanyShop = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), locationId: z.coerce.number().int(), on: z.boolean() }),
  run: async ({ businessId, locationId, on }, session) => {
    const { scoped } = await shopsOf(businessId);
    const name = await inBusiness(scoped, async () => (await getDb()).transaction(async (tx) => {
      const shops = await tx.select({ id: s.locations.id, name: s.locations.name, off: s.locations.switchedOff }).from(s.locations).where(and(eq(s.locations.businessId, businessId), isNull(s.locations.deletedAt))).orderBy(s.locations.id).for("update");
      const shop = shops.find((l) => l.id === locationId);
      if (!shop) throw new AppError("No such shop in this business");
      if (!on && !shops.some((l) => l.id !== locationId && !l.off)) throw new AppError("This is its only shop that is on. To stop the whole company, switch the business off instead.");
      await tx.update(s.locations).set({ switchedOff: !on, updatedAt: new Date() }).where(eq(s.locations.id, locationId));
      return shop.name;
    }));
    await audit(businessId, session.user.id, "location", locationId, on ? "turned_on_by_admin" : "turned_off_by_admin", { name });
    pingSync(businessId);
    revalidatePath("/admin", "layout");
    return { on, name };
  },
});

/**
 * docs/18 §0 "Changing setup", docs/19 §13: the setups one company may use. Like modules, the list starts from the plan
 * and only the difference is stored (subscriptions.module_overrides.setupsAdd / setupsRemove), so a later change to the
 * plan still reaches it. What the company *runs* isn't set here: it follows from its PCs (runningSetup).
 *
 * Taking cloud sync (B and C) away while a PC still holds bills the website hasn't got would strand them on that PC,
 * so it is refused until every syncing PC has said it sent everything — or the super admin confirms (`force`) after
 * checking the PCs by hand (a PC on an older app never says). Taking the desktop app away from PCs in use: the same.
 */
export const setCompanySetup = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), setups: z.array(z.enum(SETUPS)).min(1, "Allow at least one setup"), force: z.boolean().default(false) }),
  run: async ({ businessId, setups, force }, session) => {
    const db = await getControlDb();
    const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId));
    if (!row) throw new AppError("Put the company on a plan first");
    const move = await (await import("./offline-move-state")).offlineMoveOf(businessId);
    await (await import("./offline-move-state")).refuseWhileMoving(businessId);
    if (move && setups.some((k) => k !== "offline_hub")) throw new AppError("This business works on its shop PC. Use Go back online first: its data has to come back before other setups can be used.");
    const chosen = new Set<string>(setups);
    const overrides: ModuleOverrides = {
      ...(row.sub.moduleOverrides ?? {}),
      setupsAdd: SETUPS.filter((k) => chosen.has(k) && !row.plan.setups.includes(k)),
      setupsRemove: row.plan.setups.filter((k) => !chosen.has(k)),
    };
    const before = allowedSetups(row.plan.setups, row.sub.moduleOverrides), after = allowedSetups(row.plan.setups, overrides);
    const sync = (l: string[]) => l.some((k) => k === "hub_sync" || k === "per_pc");
    const desktop = (l: string[]) => l.some((k) => k !== "cloud");
    const { devicesOf } = await import("./licensing");
    const pcs = (await devicesOf(businessId)).filter((d) => !d.revokedAt);
    const label = (d: (typeof pcs)[number]) => `${d.name ?? "PC"}${d.nodeCode ? ` (${d.nodeCode})` : ""}`;
    if (sync(before) && !sync(after)) {
      const notSent = syncingPcs(pcs).filter((d) => sendState(d) !== "sent");
      if (notSent.length && !force) throw new AppError(`Cloud sync can't be taken away yet: ${notSent.map((d) => `${label(d)} ${sendState(d) === "waiting" ? "still has bills to send" : "hasn't said it sent everything"}`).join("; ")}. Let those PCs sync first, or confirm you checked them.`, "force");
    }
    if (desktop(before) && !desktop(after) && pcs.length && !force) throw new AppError(`${pcs.length} PC${pcs.length === 1 ? " uses" : "s use"} the desktop app for this business (${pcs.map(label).join(", ")}): without a desktop setup they turn read-only at their next licence check. Remove them on the Devices tab first, or confirm.`, "force");
    await db.transaction(async (tx) => {
      await tx.update(s.subscriptions).set({ moduleOverrides: overrides, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "subscription", entityId: row.sub.id, action: "setup_changed", changes: { from: before, to: after, setupsAdd: overrides.setupsAdd, setupsRemove: overrides.setupsRemove, ...(force ? { confirmed: true } : {}) } });
    });
    revalidatePath("/admin", "layout");
    return { allowed: after };
  },
});

/** A payment received outside the app (cash / UPI / bank): extends the period by N plan periods from the later of now and the current end. */
export const recordPayment = superAction({
  schema: z.object({
    subscriptionId: z.coerce.number().int(), amount: z.coerce.number().positive("Enter the amount"), method: z.enum(["cash", "upi", "bank", "card", "other"]),
    reference: z.string().trim().nullable().default(null), paidAt: z.string().min(10), periods: z.coerce.number().int().min(0).max(36).default(1), note: z.string().trim().nullable().default(null),
  }),
  run: async (input, session) => {
    const db = await getControlDb();
    return db.transaction(async (tx) => {
      const [row] = await tx.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.id, input.subscriptionId)).for("update", { of: s.subscriptions });
      if (!row) throw new AppError("Subscription not found");
      const before = row.sub.periodEnd;
      const after = input.periods > 0 ? extendPeriod(before, companyPrice(row.plan, row.sub).period, input.periods) : before;
      // a one-time plan's payment buys updates for its months
      const updatesUntil = row.plan.period === "none" && row.plan.updatesMonths ? extendPeriod(row.sub.updatesUntil, "monthly", row.plan.updatesMonths * Math.max(1, input.periods)) : row.sub.updatesUntil;
      // a payment ends a trial; it never lifts a suspension or a cancellation — Reactivate does that, on purpose
      const status = row.sub.status === "trial" ? "active" : row.sub.status;
      await tx.update(s.subscriptions).set({ periodEnd: after, status, updatesUntil, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      const [p] = await tx.insert(s.subscriptionPayments).values({ subscriptionId: row.sub.id, amount: new Decimal(input.amount).toFixed(4), method: input.method, reference: input.reference, paidAt: new Date(input.paidAt), periods: input.periods, periodEndBefore: before, periodEndAfter: after, note: input.note, recordedBy: session.user.id }).returning({ id: s.subscriptionPayments.id });
      await logPlatform(tx, { businessId: row.sub.businessId, userId: session.user.id, entity: "subscription", entityId: row.sub.id, action: "payment_recorded", changes: { amount: input.amount, method: input.method, periods: input.periods, periodEnd: after } });
      revalidatePath("/admin", "layout");
      return { id: p!.id, periodEnd: after?.toISOString() ?? null };
    });
  },
});

export const setSubscriptionStatus = superAction({
  schema: z.object({ subscriptionId: z.coerce.number().int(), status: z.enum(["active", "suspended", "cancelled"]), reason: z.string().trim().nullable().default(null) }),
  run: async ({ subscriptionId, status, reason }, session) => {
    const db = await getControlDb();
    await db.transaction(async (tx) => {
      const [sub] = await tx.update(s.subscriptions).set({ status, updatedAt: new Date() }).where(eq(s.subscriptions.id, subscriptionId)).returning({ businessId: s.subscriptions.businessId });
      if (!sub) throw new AppError("Subscription not found");
      await logPlatform(tx, { businessId: sub.businessId, userId: session.user.id, entity: "subscription", entityId: subscriptionId, action: `status_${status}`, changes: { reason } });
    });
    revalidatePath("/admin", "layout");
    return { status };
  },
});

/**
 * A new customer (docs/20 §3): the business in the control database (directory, plan), its owner's login, and its data
 * either in the PostgreSQL database the super admin supplies — migrated and set up here — or nowhere in the cloud
 * (offline only: the desktop app keeps it). Nothing is left half-made: a failure removes the login and the records.
 */
export const createBusinessAdmin = superAction({
  schema: z.object({
    businessName: z.string().trim().min(2), shopName: z.string().trim().min(2), state: z.string().trim().default(""), stateCode: z.string().trim().regex(/^\d{2}$/, "2 digits").or(z.literal("")).default(""),
    ownerName: z.string().trim().min(1), ownerEmail: z.string().trim().toLowerCase().email(), ownerPassword: z.string().min(8, "At least 8 characters"),
    planId: int(1), trial: z.boolean().default(true),
    shopType: z.enum(SHOP_TYPE_KEYS).default("general"),
    // docs/03 §2a: the country fills currency + time zone (changeable later in Settings › Business) and the phone rules
    countryId: z.coerce.number().int().positive().nullable().default(null),
    // shared = in this installation's main database (a dedicated server's company, or a small one) — no database of its own
    dataSetup: z.enum(["cloud", "offline", "shared"]),
    databaseUrl: z.string().trim().nullable().default(null), directUrl: z.string().trim().nullable().default(null),
    subdomain: z.string().trim().toLowerCase().nullable().default(null),
  }),
  run: async (input, session) => {
    if (isDesktop()) throw new AppError("Create businesses on the website");
    // the installation's company limit (deployment licence, lib/platform/deployment.ts)
    const cap = await companyCapacity();
    if (cap.full) throw new AppError(`This installation is licensed for ${cap.max} compan${cap.max === 1 ? "y" : "ies"} — it has ${cap.used}. Ask Quikpair to extend the licence.`);
    const db = await getControlDb();
    const country = input.countryId == null ? DEFAULT_COUNTRY : countryById(input.countryId);
    if (!country) throw new AppError("Pick a country", "countryId");
    // GST state + state code are Indian; elsewhere the first shop has none
    if (country.code !== "IN") { input.state = ""; input.stateCode = ""; }
    const plan = input.planId ? (await db.select().from(s.plans).where(eq(s.plans.id, input.planId)))[0] : null;
    if (input.planId && !plan) throw new AppError("Plan not found", "planId");
    if (plan?.countryId != null && plan.countryId !== country.id) throw new AppError(`That plan is for ${countryById(plan.countryId)?.name ?? "another country"}`, "planId");
    if (input.subdomain) await checkSubdomain(db, input.subdomain, null);
    if (input.dataSetup === "cloud") {
      if (!input.databaseUrl) throw new AppError("Paste the business's PostgreSQL address", "databaseUrl");
      const check = await checkDatabase(input.databaseUrl);
      if (!check.ok) throw new AppError(check.error, "databaseUrl");
      if (input.directUrl) { const d = await checkDatabase(input.directUrl); if (!d.ok) throw new AppError(d.error, "directUrl"); }
    }
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await sb.auth.admin.createUser({ email: input.ownerEmail, password: input.ownerPassword, email_confirm: true });
    if (error || !data.user) throw new AppError(`Could not create the owner's login: ${error?.message ?? "unknown error"}`, "ownerEmail");
    let id: number | null = null;
    try {
      id = await db.transaction(async (tx) => {
        // the control database's record: name, subdomain, setup — the business's own rows live in its database
        // an offline company's registered details (docs/39 §12.6): its PCs build the business from them ("Confirm and start")
        const registered = input.dataSetup === "offline" ? { v: 1, shopName: input.shopName, address: null, phone: null, state: input.state || null, stateCode: input.stateCode || null, ownerName: input.ownerName, ownerEmail: input.ownerEmail } : undefined;
        const [b] = await tx.insert(s.businesses).values({ name: input.businessName, subdomain: input.subdomain, ...newBusinessFields(country), shopType: input.shopType, settings: { pos: { require_register: true }, setup: input.dataSetup === "offline" ? "offline_hub" : "cloud", ...(registered ? { registered } : {}) } }).returning();
        if (plan) {
          // trial when asked and the plan has one; otherwise paid until today — the first payment extends it
          const trial = input.trial && plan.trialDays > 0;
          await tx.insert(s.subscriptions).values({ businessId: b!.id, planId: plan.id, status: trial ? "trial" : "active", periodEnd: plan.period === "none" ? null : new Date(Date.now() + (trial ? plan.trialDays : 0) * 86400_000),
            devicesAllowed: plan.devicesIncluded, updatesUntil: plan.updatesMonths ? extendPeriod(null, "monthly", plan.updatesMonths) : null });
        }
        // kept in the main database: its shop, defaults, roles and owner are made here, in the same transaction
        if (input.dataSetup === "shared") await seedCompany(tx as never, { businessId: b!.id, name: input.businessName, shopName: input.shopName, state: input.state, stateCode: input.stateCode, shopType: input.shopType, countryId: country.id, owner: { authUserId: data.user.id, name: input.ownerName, email: input.ownerEmail } });
        await logPlatform(tx, { businessId: b!.id, userId: session.user.id, entity: "business", entityId: b!.id, action: "created_by_super_admin", changes: { owner: input.ownerEmail, country: country.code, plan: plan?.name ?? null, dataSetup: input.dataSetup, subdomain: input.subdomain } });
        return b!.id;
      });
      if (input.dataSetup !== "shared") await recordTenant(id, input.dataSetup, input.databaseUrl, input.directUrl);
      if (input.dataSetup === "cloud") {
        const { version } = await createBusinessInDatabase(input.directUrl ?? input.databaseUrl!, { businessId: id, name: input.businessName, shopName: input.shopName, state: input.state, stateCode: input.stateCode, shopType: input.shopType, countryId: country.id, owner: { authUserId: data.user.id, name: input.ownerName, email: input.ownerEmail } });
        await markTenant(id, "ready", version, null);
      }
      await addToDirectory(data.user.id, id);
      // the owner's welcome email (docs/12 §6a): queued, so a mail problem never undoes the new business
      await (await import("./mail-notices")).queueWelcome({ businessId: id, ownerEmail: input.ownerEmail, ownerName: input.ownerName, businessName: input.businessName, planName: plan?.name ?? null,
        trialEnds: plan && input.trial && plan.trialDays > 0 ? new Date(Date.now() + plan.trialDays * 86400_000) : null, timeZone: newBusinessFields(country).timeZone ?? "Asia/Kolkata" })
        .catch((e) => console.error("[welcome mail]", e instanceof Error ? e.message : e));
      revalidatePath("/admin", "layout");
      return { id };
    } catch (e) {
      // nothing half-made: the login, the directory and the control records go (tables already created in the supplied
      // database stay — it can be used again for this business, never silently wiped)
      await sb.auth.admin.deleteUser(data.user.id).catch(() => {});
      if (id) {
        const bid = id;
        await db.transaction(async (tx) => {
          await tx.delete(s.loginDirectory).where(eq(s.loginDirectory.businessId, bid));
          await tx.delete(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid));
          await tx.delete(s.subscriptions).where(eq(s.subscriptions.businessId, bid));
          await tx.delete(s.businesses).where(eq(s.businesses.id, bid));
        }).catch(() => {});
      }
      if (e instanceof AppError) throw e;
      throw new AppError(`Setting up the business's database failed: ${e instanceof Error ? e.message : String(e)}`, input.dataSetup === "cloud" ? "databaseUrl" : undefined);
    }
  },
});

/** Super admin › business › Web address › Change (docs/45): its subdomain and its own domain. The server picks it up within minutes. */
export const saveBusinessAddresses = superAction({
  schema: z.object({ businessId: z.coerce.number().int().positive(), subdomain: z.string().trim().toLowerCase().transform((v) => v || null), domain: z.string().trim().max(300).transform((v) => v || null) }),
  run: async ({ businessId, ...input }, session) => {
    if (isDesktop()) throw new AppError("Web addresses are set on the website");
    const db = await getControlDb();
    const to = await db.transaction(async (tx) => {
      const r = await setAddressesTx(tx, businessId, input);
      if (r.from.subdomain !== r.to.subdomain || r.from.domain !== r.to.domain) await logPlatform(tx, { businessId, userId: session.user.id, entity: "business", entityId: businessId, action: "web_address_changed", changes: r });
      return r.to;
    });
    forgetCompanyOrigins();
    revalidatePath("/admin", "layout");
    return to;
  },
});

/** Super admin › business › Company details › Edit (docs/39 §12.6): an offline company's details, sent to its PCs. */
export const saveCompanyDetails = superAction({
  schema: companyDetailsSchema,
  run: async (input, session) => {
    if (isDesktop()) throw new AppError("Company details are kept on the website");
    const db = await getControlDb();
    const r = await db.transaction((tx) => saveCompanyDetailsIn(tx as never, input, session.user.id));
    revalidatePath("/admin", "layout");
    return r;
  },
});

/** Super admin › business › Overview › Company details: which details version each of an offline company's PCs has. */
export async function companyDetailsPcs(businessId: number) {
  await requireSuperAdmin();
  const rows = await detailsOnPcs(await getControlDb() as never, businessId);
  return rows.map((r) => ({ ...r, lastSeen: r.lastSeen ? r.lastSeen.toISOString() : null }));
}

/** Bring one business's own database up to this version now (Super admin › business › Update database). */
export const runTenantMigration = superAction({
  schema: z.object({ businessId: z.coerce.number().int() }),
  run: async ({ businessId }, session) => {
    const r = await migrateTenant(businessId);
    const db = await getControlDb();
    await logPlatform(db, { businessId, userId: session.user.id, entity: "tenant_database", entityId: businessId, action: r.ok ? "migrated" : "migration_failed", changes: { version: r.version, error: r.error ?? null } });
    revalidatePath("/admin", "layout");
    if (!r.ok) throw new AppError(`Update failed: ${r.error}`);
    return { version: r.version };
  },
});

/** Move a business that is still in the control database into its own (empty) PostgreSQL database (docs/20 §6). */
export const moveBusinessToDatabase = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), databaseUrl: z.string().trim().min(10, "Paste the PostgreSQL address"), directUrl: z.string().trim().nullable().default(null) }),
  run: async ({ businessId, databaseUrl, directUrl }, session) => {
    if (isDesktop()) throw new AppError("Moves run on the website");
    await (await import("./offline-move-state")).refuseWhileMoving(businessId);
    const { moveBusiness } = await import("./tenant-move");
    const r = await moveBusiness(businessId, databaseUrl, directUrl);
    await logPlatform((await getControlDb()), { businessId, userId: session.user.id, entity: "tenant_database", entityId: businessId, action: "move_started_by", changes: { rows: r.rows } });
    revalidatePath("/admin", "layout");
    return r;
  },
});

/** After a move: remove the business's old copy from the control database. */
export const removeOldCopy = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), confirm: z.literal("DELETE") }),
  run: async ({ businessId }, session) => {
    const { removeMovedRows } = await import("./tenant-move");
    await removeMovedRows(businessId);
    await logPlatform((await getControlDb()), { businessId, userId: session.user.id, entity: "tenant_database", entityId: businessId, action: "old_copy_removed" });
    revalidatePath("/admin", "layout");
    return { ok: true };
  },
});

// ---------- desktop PCs and activation keys (docs/19 §9) ----------
export async function licensingOf(businessId: number) {
  await requireSuperAdmin();
  const { devicesOf, keysOf } = await import("./licensing");
  const [devices, keys] = await Promise.all([devicesOf(businessId), keysOf(businessId)]);
  // the key hash never leaves the server
  return { devices, keys: keys.map((k) => ({ id: k.id, hint: k.hint, usesAllowed: k.usesAllowed, uses: k.uses, expiresAt: k.expiresAt, note: k.note, revokedAt: k.revokedAt, createdAt: k.createdAt })) };
}
export const createKeyAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), usesAllowed: z.coerce.number().int().min(1).max(100).default(1), expiresAt: z.string().nullable().default(null), note: z.string().trim().nullable().default(null) }),
  run: async ({ businessId, usesAllowed, expiresAt, note }, session) => {
    const { createActivationKey } = await import("./licensing");
    const key = await createActivationKey(businessId, { usesAllowed, expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59`) : null, note }, session.user.id);
    revalidatePath("/admin", "layout");
    return { key };
  },
});
export const revokeKeyAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), keyId: z.coerce.number().int() }),
  run: async ({ businessId, keyId }, session) => { const { revokeKey } = await import("./licensing"); await revokeKey(businessId, keyId, session.user.id); revalidatePath("/admin", "layout"); return { ok: true }; },
});
export const revokeDeviceAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), deviceId: z.coerce.number().int() }),
  run: async ({ businessId, deviceId }, session) => { const { revokeDevice } = await import("./licensing"); await revokeDevice(businessId, deviceId, session.user.id); revalidatePath("/admin", "layout"); return { ok: true }; },
});
export const activateOfflineAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), pcCode: z.string().trim().min(20).max(4000) }),
  run: async ({ businessId, pcCode }, session) => {
    const { activateOffline } = await import("./licensing");
    const r = await activateOffline(businessId, pcCode, session.user.id);
    revalidatePath("/admin", "layout");
    return r;
  },
});

// ---------- running a business: on/off, database address, its users, "Log in as" ----------
const audit = async (businessId: number, userId: number, entity: string, entityId: number, action: string, changes: Record<string, unknown> | null = null) =>
  logPlatform((await getControlDb()), { businessId, userId, entity, entityId, action, changes });

/** Switch a business off (nobody of it signs in; its PCs stop renewing) or back on. Its data is kept as it is. */
export const setBusinessActive = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), active: z.boolean(), reason: z.string().trim().max(300).nullable().default(null) }),
  run: async ({ businessId, active, reason }, session) => {
    const db = await getControlDb();
    const [b] = await db.update(s.businesses).set({ isActive: active, updatedAt: new Date() }).where(eq(s.businesses.id, businessId)).returning({ id: s.businesses.id });
    if (!b) throw new AppError("No such business");
    // its own database keeps a copy of the row: keep them alike (best effort — the control database decides)
    const [t] = await db.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
    if (t?.kind === "cloud") await withBusiness(businessId, async () => (await getDb()).update(s.businesses).set({ isActive: active }).where(eq(s.businesses.id, businessId))).catch(() => {});
    await audit(businessId, session.user.id, "business", businessId, active ? "switched_on" : "switched_off", { reason });
    revalidatePath("/admin", "layout");
    return { active };
  },
});

/** A business with its own database: a new address for it (moved server, new password). Same data, same status. */
export const changeDatabaseAddress = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), databaseUrl: z.string().trim().min(10, "Paste the PostgreSQL address"), directUrl: z.string().trim().nullable().default(null) }),
  run: async ({ businessId, databaseUrl, directUrl }, session) => {
    if (isDesktop()) throw new AppError("Runs on the website");
    const db = await getControlDb();
    const [t] = await db.select({ kind: s.tenantDatabases.kind, host: s.tenantDatabases.host }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
    if (t?.kind !== "cloud") throw new AppError("Only a business with its own cloud database has an address to change");
    await (await import("./offline-move-state")).refuseWhileMoving(businessId);
    const c = await checkSameBusiness(databaseUrl, businessId);
    if (!c.ok) throw new AppError(c.error, "databaseUrl");
    if (directUrl) {
      const d = await checkSameBusiness(directUrl, businessId);
      if (!d.ok) throw new AppError(d.error, "directUrl");
    }
    await changeTenantAddress(businessId, databaseUrl, directUrl || null);
    // hosts only — never the addresses themselves (they carry the password)
    await audit(businessId, session.user.id, "tenant_database", businessId, "address_changed", { from: t.host, to: c.host });
    revalidatePath("/admin", "layout");
    return { host: c.host };
  },
});

/**
 * Setup D (docs/24 §2): the login the business's PCs use to work straight on its own database — set, replaced or
 * removed. Checked first (same business, not a superuser, can write). PCs get a new one at their next licence renewal.
 */
export const setDeviceDatabaseAddress = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), databaseUrl: z.string().trim().nullable().default(null) }),
  run: async ({ businessId, databaseUrl }, session) => {
    if (isDesktop()) throw new AppError("Runs on the website");
    const db = await getControlDb();
    const [t] = await db.select({ kind: s.tenantDatabases.kind, host: s.tenantDatabases.deviceHost }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
    if (t?.kind !== "cloud") throw new AppError("Setup D needs the business's own database first (Move to its own database)");
    if (!databaseUrl) {
      await setDeviceAddress(businessId, null);
      await audit(businessId, session.user.id, "tenant_database", businessId, "device_address_removed", { host: t.host });
      revalidatePath("/admin", "layout");
      return { host: null };
    }
    const c = await checkDeviceLogin(databaseUrl, businessId);
    if (!c.ok) throw new AppError(c.error, "databaseUrl");
    await setDeviceAddress(businessId, databaseUrl);
    await audit(businessId, session.user.id, "tenant_database", businessId, "device_address_set", { from: t.host, to: c.host });
    revalidatePath("/admin", "layout");
    return { host: c.host };
  },
});

/** One user of a business, read from wherever its data is; never a super admin. */
/** Read a business's own database for Super admin; when it can't be opened, say why in admin words. */
async function inBusiness<T>(scoped: number | null, fn: () => Promise<T>): Promise<T> {
  const { TenantUnavailableError } = await import("@/lib/db/tenant");
  return withBusiness(scoped, fn).catch((e) => {
    if (!(e instanceof TenantUnavailableError)) throw e;
    throw new AppError(e.reason === "failed"
      ? "This business's own database can't be opened — its saved address can't be read (DB_CRED_KEY on the server must be the key it was saved with) or its set-up failed. See its Data tab."
      : `This business's own database isn't usable right now (${e.reason.replace("_", " ")}). See its Data tab.`);
  });
}

async function businessUser(businessId: number, userId: number) {
  const [t] = await (await getControlDb()).select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
  if (t?.kind === "offline") throw new AppError("This business runs on its own PCs — manage its users there");
  const scoped = t ? businessId : null;
  const [u] = await inBusiness(scoped, async () => (await getDb()).select().from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, businessId), isNull(s.users.deletedAt))));
  if (!u || u.isSuperAdmin) throw new AppError("No such user in this business");
  return { user: u, scoped };
}

const supabaseAdmin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

/** Set a new password for a user's login (they should change it after). */
export const resetUserPasswordAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), userId: z.coerce.number().int(), password: z.string().min(8, "At least 8 characters").max(72) }),
  run: async ({ businessId, userId, password }, session) => {
    const { user } = await businessUser(businessId, userId);
    if (!user.authUserId) throw new AppError("This user has no login (PIN-only) — set a login in the business's Settings › Users");
    const { error } = await supabaseAdmin().auth.admin.updateUserById(user.authUserId, { password });
    if (error) throw new AppError(`Couldn't set the password: ${error.message}`, "password");
    // setup-D PCs keep a hash of the old password in the business's database: forget it (they re-check with the website)
    const { scoped } = await businessUser(businessId, userId);
    await withBusiness(scoped, async () => (await getDb()).update(s.users).set({ passwordHash: null }).where(eq(s.users.id, userId)));
    await audit(businessId, session.user.id, "user", userId, "password_reset_by_admin");
    return { ok: true };
  },
});

/** Turn a user of a business on or off (off: can't sign in; their records stay). */
export const setUserActiveAdmin = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), userId: z.coerce.number().int(), active: z.boolean() }),
  run: async ({ businessId, userId, active }, session) => {
    const { scoped } = await businessUser(businessId, userId);
    await withBusiness(scoped, async () => (await getDb()).update(s.users).set({ isActive: active, updatedAt: new Date() }).where(and(eq(s.users.id, userId), eq(s.users.businessId, businessId))));
    await audit(businessId, session.user.id, "user", userId, active ? "activated_by_admin" : "deactivated_by_admin");
    revalidatePath("/admin", "layout");
    return { active };
  },
});

/**
 * "Log in as": this browser sees the business exactly as that user does, for up to an hour, until "Back to Super admin".
 * Logged, start and end. The super admin's own sign-in stays; nothing is changed on the user's login.
 */
export const impersonateUser = superAction({
  schema: z.object({ businessId: z.coerce.number().int(), userId: z.coerce.number().int() }),
  run: async ({ businessId, userId }, session) => {
    if (isDesktop()) throw new AppError("Runs on the website");
    const { user } = await businessUser(businessId, userId);
    if (!user.authUserId) throw new AppError("This user has no login (PIN-only) — pick a user who signs in with email or username");
    if (!user.isActive) throw new AppError("This user is turned off — turn them on first");
    const realId = await realAuthUserId();
    if (!realId) throw new AppError("Sign in again");
    const t = await impersonationToken(user.authUserId, realId);
    (await cookies()).set(IMPERSONATE_COOKIE, t.value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: t.until });
    forgetRequestCache(); // the rest of this call acts as the user being looked at
    await audit(businessId, session.user.id, "user", userId, "impersonate_start", { until: t.until.toISOString() });
    return { ok: true };
  },
});

/** "Log in as owner" (Super admin header / list): the business's first owner (a user with a system role). */
export const impersonateOwner = superAction({
  schema: z.object({ businessId: z.coerce.number().int() }),
  run: async ({ businessId }) => {
    const [t] = await (await getControlDb()).select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId));
    if (t?.kind === "offline") throw new AppError("This business runs on its own PCs — there is nothing to log in to on the website");
    const [owner] = await inBusiness(t ? businessId : null, async () => (await getDb()).select({ id: s.users.id }).from(s.users)
      .innerJoin(s.userRoles, eq(s.userRoles.userId, s.users.id)).innerJoin(s.roles, eq(s.roles.id, s.userRoles.roleId))
      .where(and(eq(s.users.businessId, businessId), eq(s.roles.isSystem, true), eq(s.users.isActive, true), isNull(s.users.deletedAt), sql`${s.users.authUserId} is not null`))
      .orderBy(asc(s.users.id)).limit(1));
    if (!owner) throw new AppError("This business has no owner who signs in — pick a user on its Users tab");
    const r = await impersonateUser({ businessId, userId: owner.id });
    if (!r.ok) throw new AppError(r.error.message);
    return { ok: true };
  },
});

/** "Test the connection only": the same checks as Create / Move, without creating or copying anything. */
export const testDatabaseAddress = superAction({
  schema: z.object({ databaseUrl: z.string().trim().min(10, "Paste the PostgreSQL address"), businessId: z.coerce.number().int().nullable().default(null), existing: z.boolean().default(false) }),
  run: async ({ databaseUrl, businessId, existing }) => {
    const c = existing && businessId ? await checkSameBusiness(databaseUrl, businessId) : await checkDatabase(databaseUrl, businessId ?? undefined);
    if (!c.ok) throw new AppError(c.error, "databaseUrl");
    return { host: c.host, version: c.version, fresh: c.fresh };
  },
});
