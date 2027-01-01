import "server-only";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import { getControlDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { CUSTOM_SQL_HASH, migrateDatabase, schemaVersion, SCHEMA_VERSION } from "@/lib/db/migrate";
import { maskUrl, open, seal } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { applyShopType, provisionBusiness, seedPermissionRegistry } from "./provision";
import type { ShopType } from "@/lib/modules/shop-types";
import { countryById, DEFAULT_COUNTRY, newBusinessFields } from "@/lib/countries";

/**
 * A business's own database (docs/20 §3): test the address the super admin supplied, bring it to the current schema,
 * create the business in it, and keep the control database's record (tenant_databases) in step. Also the per-business
 * migration run after a deploy (§4).
 */
const s = schema;
const connect = (url: string) => postgres(url, { prepare: false, max: 1, connect_timeout: 15, idle_timeout: 5, onnotice: () => {}, ssl: tlsFor(url) });
/** TLS for anything but this machine, unless the address says otherwise (?sslmode=…). */
export function tlsFor(url: string): "require" | undefined {
  if (/[?&]sslmode=/.test(url)) return undefined;
  try { return ["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname) ? undefined : "require"; } catch { return undefined; }
}

/**
 * Supabase's "Direct connection" (db.<project>.supabase.co) answers over IPv6 only: this server may reach it while the
 * machine that runs the updates after a release can't. Refused wherever an address is saved; null = fine.
 */
export function directAddressError(url: string): string | null {
  let host = "";
  try { host = new URL(url).hostname; } catch { return null; } // the caller says it isn't an address
  return /^db\.[a-z0-9]+\.supabase\.co$/i.test(host)
    ? "This is Supabase's Direct connection, which updates can't always reach. In Supabase press Connect and copy the pooler address instead (Transaction pooler, port 6543; for Direct address the Session pooler, port 5432)."
    : null;
}

export type DbCheck = { ok: true; version: string; fresh: boolean; host: string } | { ok: false; error: string };

/** PostgreSQL ≥ 15, may create tables, and empty — or already ours with no business but `businessId` in it. */
export async function checkDatabase(url: string, businessId?: number): Promise<DbCheck> {
  let host = "";
  try { host = new URL(url).host; } catch { return { ok: false, error: "That isn't a PostgreSQL address (postgres://user:password@host:5432/database)" }; }
  const direct = directAddressError(url);
  if (direct) return { ok: false, error: direct };
  const sql = connect(url);
  try {
    const [v] = await sql<{ num: number; version: string }[]>`select current_setting('server_version_num')::int as num, current_setting('server_version') as version`;
    if (!v || v.num < 150000) return { ok: false, error: `PostgreSQL 15 or newer is needed — this server is ${v?.version ?? "unknown"}` };
    const [p] = await sql<{ db: boolean; sch: boolean }[]>`select has_database_privilege(current_user, current_database(), 'CREATE') as db, has_schema_privilege(current_user, 'public', 'CREATE') as sch`;
    if (!p?.db || !p?.sch) return { ok: false, error: "This login can't create tables in the database (it needs CREATE on the database and on schema public)" };
    const [tables] = await sql<{ n: number }[]>`select count(*)::int as n from information_schema.tables where table_schema = 'public'`;
    if (!tables?.n) return { ok: true, version: v.version, fresh: true, host };
    // not empty: only a database of ours (earlier attempt, or this same business again) may be reused
    const ours = (await schemaVersion(sql)) > 0 && (await sql<{ ok: boolean }[]>`select to_regclass('public.businesses') is not null as ok`)[0]?.ok;
    if (!ours) return { ok: false, error: "This database already has other tables. Use an empty database — nothing in it will be overwritten." };
    const others = await sql<{ id: number }[]>`select id from businesses ${businessId ? sql`where id <> ${businessId}` : sql``} limit 1`;
    if (others.length) return { ok: false, error: "This database already holds another business" };
    return { ok: true, version: v.version, fresh: false, host };
  } catch (e) {
    return { ok: false, error: `Could not connect: ${e instanceof Error ? e.message.replace(url, maskUrl(url)) : String(e)}` };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

/**
 * A new address for a business that already has its own database (moved server, new password, pooler): it must reach
 * a database of ours that already holds this very business — so a typo can't point the business at someone else's data.
 */
export async function checkSameBusiness(url: string, businessId: number): Promise<DbCheck> {
  let host = "";
  try { host = new URL(url).host; } catch { return { ok: false, error: "That isn't a PostgreSQL address (postgres://user:password@host:5432/database)" }; }
  const direct = directAddressError(url);
  if (direct) return { ok: false, error: direct };
  const sql = connect(url);
  try {
    const [v] = await sql<{ version: string }[]>`select current_setting('server_version') as version`;
    const ours = (await schemaVersion(sql)) > 0 && (await sql<{ ok: boolean }[]>`select to_regclass('public.businesses') is not null as ok`)[0]?.ok;
    if (!ours) return { ok: false, error: "This database isn't one of ours — it has no billing tables" };
    const [b] = await sql<{ n: number }[]>`select count(*)::int as n from businesses where id = ${businessId}`;
    if (!b?.n) return { ok: false, error: "This database doesn't hold this business — check the address" };
    const [others] = await sql<{ n: number }[]>`select count(*)::int as n from businesses where id <> ${businessId}`;
    if (others?.n) return { ok: false, error: "This database also holds other businesses — check the address" };
    return { ok: true, version: v?.version ?? "", fresh: false, host };
  } catch (e) {
    return { ok: false, error: `Could not connect: ${e instanceof Error ? e.message.replace(url, maskUrl(url)) : String(e)}` };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

/**
 * Setup D (docs/24 §2.2): the login the business's PCs use to work straight on its database. It must not be a
 * superuser nor the owner's login (owns the tables, or can create roles / databases — Supabase's `postgres` is no
 * superuser but is all of that) — a PC is easier to take apart than our server — must pass row security (the tables keep it on for tablets;
 * like our server, the PCs aren't bound by it: bypassrls), must be able to read and write the billing tables, and must
 * reach this same business (like a changed address).
 */
export async function checkDeviceLogin(url: string, businessId: number): Promise<DbCheck> {
  try { new URL(url); } catch { return checkSameBusiness(url, businessId); }
  const direct = directAddressError(url);
  if (direct) return { ok: false, error: direct };
  const sql = connect(url);
  try {
    // asked first: without bypassrls, row security hides every business, which would read as "wrong database"
    const [r] = await sql<{ su: boolean; rls: boolean; owner: boolean; w: boolean | null }[]>`select r.rolsuper as su, r.rolbypassrls as rls,
      (r.rolcreaterole or r.rolcreatedb or exists (select 1 from pg_tables t where t.schemaname = 'public' and t.tableowner = current_user)) as owner,
      case when to_regclass('public.documents') is null or to_regclass('public.number_sequences') is null then null
        else has_table_privilege(current_user, 'public.documents', 'INSERT, UPDATE, SELECT') and has_table_privilege(current_user, 'public.number_sequences', 'INSERT, UPDATE') end as w
      from pg_roles r where r.rolname = current_user`;
    if (r?.su) return { ok: false, error: "This login is a superuser — make a separate login for the PCs (the guide shows how)" };
    // Supabase's postgres login isn't a superuser, but it owns the tables and can create roles: never for PCs either
    if (r?.owner) return { ok: false, error: "This is the database owner's login — make a separate login for the PCs (the guide shows how)" };
    if (r && !r.rls) return { ok: false, error: "This login is held back by row security — create it with bypassrls (the guide shows how)" };
    if (r?.w === false) return { ok: false, error: "This login can't write the billing tables — grant it access (the guide shows how)" };
  } catch (e) {
    return { ok: false, error: `Could not connect: ${e instanceof Error ? e.message.replace(url, maskUrl(url)) : String(e)}` };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
  // no billing tables (w null) → checkSameBusiness says so
  return checkSameBusiness(url, businessId);
}

/** Store (or clear, with null) the PCs' login for setup D. */
export async function setDeviceAddress(businessId: number, url: string | null) {
  const db = await getControlDb();
  await db.update(s.tenantDatabases).set({ deviceUrlSealed: url ? await seal(url) : null, deviceHost: url ? new URL(url).host : null, updatedAt: new Date() })
    .where(and(eq(s.tenantDatabases.businessId, businessId), eq(s.tenantDatabases.kind, "cloud")));
}

/** The PCs' login for setup D, opened — only for handing to an activated PC of that business. Null when not set. */
export async function deviceAddressOf(businessId: number): Promise<string | null> {
  const db = await getControlDb();
  const [t] = await db.select({ sealed: s.tenantDatabases.deviceUrlSealed, status: s.tenantDatabases.status }).from(s.tenantDatabases)
    .where(and(eq(s.tenantDatabases.businessId, businessId), eq(s.tenantDatabases.kind, "cloud")));
  return t?.sealed ? open(t.sealed) : null;
}

/** Store a new address for a business's own database — its status and schema version are left as they are. */
export async function changeTenantAddress(businessId: number, url: string, directUrl: string | null) {
  const db = await getControlDb();
  await db.update(s.tenantDatabases).set({ urlSealed: await seal(url), directUrlSealed: directUrl ? await seal(directUrl) : null, host: new URL(url).host, updatedAt: new Date() })
    .where(and(eq(s.tenantDatabases.businessId, businessId), eq(s.tenantDatabases.kind, "cloud")));
}

export type NewTenant = {
  businessId: number; name: string; shopName: string; state: string; stateCode: string;
  /** docs/25 §3.1 — preset modules and categories; omitted = the old defaults */
  shopType?: ShopType;
  /** countries.id — fills currency, time zone and phone rules (docs/03 §2a); absent = India */
  countryId?: number | null;
  owner: { authUserId: string; name: string; email: string };
};

/**
 * Migrate the supplied database and create the business in it — same id as in the control database — with its first
 * shop, defaults, roles and owner. One transaction for the business rows, so a failure leaves no half business.
 */
export async function createBusinessInDatabase(url: string, t: NewTenant) {
  const client = connect(url);
  try {
    await migrateDatabase(client);
    const db = drizzle(client, { schema, casing: "snake_case" });
    await seedPermissionRegistry(db as never);
    await db.transaction(async (tx) => {
      if ((await tx.select({ id: s.businesses.id }).from(s.businesses).where(eq(s.businesses.id, t.businessId))).length) return; // done on an earlier try
      const c = newBusinessFields(countryById(t.countryId) ?? DEFAULT_COUNTRY);
      await tx.execute(sql`insert into businesses (id, name, tax_label_1, country_id, currency_code, currency_symbol, currency_placement, currency_precision, time_zone, enabled_modules, settings) overriding system value
        values (${t.businessId}, ${t.name}, ${c.taxLabel1}, ${c.countryId}, ${c.currencyCode}, ${c.currencySymbol}, ${c.currencyPlacement}, ${c.currencyPrecision}, ${c.timeZone},
          ${JSON.stringify({ kitchen: true, printer: true, delivery: true })}::jsonb, ${JSON.stringify({ setup: "cloud" })}::jsonb)`);
      await seedCompany(tx as never, t);
    });
    return { version: await schemaVersion(client) };
  } finally {
    await client.end({ timeout: 5 }).catch(() => {});
  }
}

/**
 * A new company's own rows, after its `businesses` row: first shop, defaults and roles, the owner with the Admin role.
 * Used for a company in its own database (above) and for one kept in the main database (Super admin › New business).
 */
export async function seedCompany(tx: Db, t: NewTenant) {
  const [loc] = await tx.insert(s.locations).values({ businessId: t.businessId, code: t.shopName.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "SHOP", name: t.shopName, state: t.state || null, stateCode: t.stateCode || null, country: (countryById(t.countryId) ?? DEFAULT_COUNTRY).code }).returning();
  await provisionBusiness(tx as never, t.businessId);
  if (t.shopType) await applyShopType(tx as never, t.businessId, t.shopType);
  const [u] = await tx.insert(s.users).values({ authUserId: t.owner.authUserId, businessId: t.businessId, username: "owner", email: t.owner.email, firstName: t.owner.name, defaultLocationId: loc!.id }).returning();
  const admin = await tx.query.roles.findFirst({ where: (r, { and: a, eq: e }) => a(e(r.businessId, t.businessId), e(r.isSystem, true)) });
  await tx.insert(s.userRoles).values({ userId: u!.id, roleId: admin!.id });
  await tx.insert(s.userLocations).values({ userId: u!.id, locationId: loc!.id });
}

/** Store a business's database address (sealed) in the control database. */
export async function recordTenant(businessId: number, kind: "cloud" | "offline", url: string | null, directUrl: string | null) {
  const db = await getControlDb();
  const values = { kind, urlSealed: url ? await seal(url) : null, directUrlSealed: directUrl ? await seal(directUrl) : null, host: url ? new URL(url).host : null, status: kind === "offline" ? "ready" : "provisioning", updatedAt: new Date() };
  await db.insert(s.tenantDatabases).values({ businessId, ...values }).onConflictDoUpdate({ target: s.tenantDatabases.businessId, set: values });
}

export async function markTenant(businessId: number, status: "ready" | "failed" | "needs_attention", version: number | null, error: string | null) {
  const db = await getControlDb();
  // a database brought up to `version` also has this build's custom SQL (migrateDatabase runs it every time)
  await db.update(s.tenantDatabases).set({ status, ...(version != null ? { schemaVersion: version, customSqlHash: CUSTOM_SQL_HASH } : {}), lastError: error, updatedAt: new Date() }).where(eq(s.tenantDatabases.businessId, businessId));
}

/** The address migrations use: the direct one when given (poolers can't always run DDL), else the normal one. */
async function migrationUrl(t: typeof s.tenantDatabases.$inferSelect) {
  const sealed = t.directUrlSealed ?? t.urlSealed;
  if (!sealed) throw new AppError("This business has no cloud database");
  return open(sealed);
}

/**
 * Customer links carry their business (`<id>-…`, lib/db/tenant.ts publicToken): that is how a link finds a business with
 * its own database. Rows saved before that — or in the control database before a move — get the prefix here, in the
 * business's own database only (in the control database an old link without it still opens, so those rows stay). Shared
 * invoices / used-phone buy slips (web-store orders keep their ids: the store app holds them), rental quotes, investor
 * statements; statements of contacts match either form (ledger.ts contactByToken), repair / feedback links always had it.
 */
export async function prefixPublicLinks(q: postgres.Sql | postgres.TransactionSql) {
  await q`update documents set public_id = business_id::text || '-' || public_id
    where public_id !~ '^[0-9]+-' and (type = 'sale' or (type = 'purchase' and sub_type = 'used_buy')) and source is distinct from 'web'`;
  await q`update rental_orders set public_token = business_id::text || '-' || public_token where public_token !~ '^[0-9]+-'`;
  await q`update investors set public_token = business_id::text || '-' || public_token where public_token is not null and public_token !~ '^[0-9]+-'`;
}

/** A connection error in words: a host with several addresses fails with an empty message and only a code. */
const connectError = (e: unknown) => (e instanceof Error ? e.message || (e as { code?: string }).code || e.name : String(e));

/**
 * Bring one business's database to this version (§4). Marks it ready, or needs_attention with the error. When it can't
 * even be connected to, nothing in it was changed: its status stays as it was, so the version that is live keeps
 * opening it (a newer build still doesn't: tenantReady compares the schema version).
 */
export async function migrateTenant(businessId: number): Promise<{ ok: boolean; version: number; error?: string }> {
  const db = await getControlDb();
  const [t] = await db.select().from(s.tenantDatabases).where(and(eq(s.tenantDatabases.businessId, businessId), eq(s.tenantDatabases.kind, "cloud")));
  if (!t) throw new AppError("This business has no cloud database");
  const client = connect(await migrationUrl(t));
  try {
    await client`select 1`;
  } catch (e) {
    await client.end({ timeout: 5 }).catch(() => {});
    const error = `Couldn't connect, so nothing was changed: ${connectError(e)}`.slice(0, 500);
    await db.update(s.tenantDatabases).set({ lastError: error, updatedAt: new Date() }).where(eq(s.tenantDatabases.businessId, businessId));
    return { ok: false, version: t.schemaVersion, error };
  }
  try {
    const { version } = await migrateDatabase(client);
    await seedPermissionRegistry(drizzle(client, { schema, casing: "snake_case" }) as never);
    await client.begin(async (tx) => {
      await tx`select set_config('app.sync_apply', 'on', true)`; // also while the business is closed here (docs/40)
      await prefixPublicLinks(tx);
    });
    await markTenant(businessId, "ready", version, null);
    return { ok: true, version };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await markTenant(businessId, "needs_attention", null, error.slice(0, 500));
    return { ok: false, version: t.schemaVersion, error };
  } finally {
    await client.end({ timeout: 5 }).catch(() => {});
  }
}

/**
 * Every cloud business behind this version — run after each deploy (scripts/migrate-tenants.ts, CI): fewer migrations,
 * or custom SQL that changed since it last ran there (the sync rules' local tables, functions — no new migration needed).
 */
export async function tenantsToMigrate() {
  const db = await getControlDb();
  return db.select({ businessId: s.tenantDatabases.businessId, version: s.tenantDatabases.schemaVersion, status: s.tenantDatabases.status })
    .from(s.tenantDatabases).where(and(eq(s.tenantDatabases.kind, "cloud"), sql`(${s.tenantDatabases.schemaVersion} < ${SCHEMA_VERSION} or ${s.tenantDatabases.customSqlHash} is distinct from ${CUSTOM_SQL_HASH} or ${s.tenantDatabases.status} = 'needs_attention')`));
}

/** Cloud businesses whose database can be used now — the cron job runner works through them. */
export async function readyTenants() {
  const db = await getControlDb();
  return (await db.select({ businessId: s.tenantDatabases.businessId }).from(s.tenantDatabases)
    .where(and(eq(s.tenantDatabases.kind, "cloud"), eq(s.tenantDatabases.status, "ready"), sql`${s.tenantDatabases.schemaVersion} >= ${SCHEMA_VERSION}`))).map((r) => r.businessId);
}

/** Login → business, read before that business's database is opened (lib/db/tenant.ts). */
export async function addToDirectory(authUserId: string, businessId: number) {
  const db = await getControlDb();
  await db.insert(s.loginDirectory).values({ authUserId, businessId }).onConflictDoUpdate({ target: s.loginDirectory.authUserId, set: { businessId } });
}
