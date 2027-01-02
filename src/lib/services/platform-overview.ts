import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getControlDb, getDb } from "@/lib/db/client";
import { idList, newestFirst, overLog, type LogPart } from "@/lib/db/log-read";
import { currentTenant, withBusiness } from "@/lib/db/tenant";
import { requireSuperAdmin } from "@/lib/auth/session";
import { companyPrice, subscriptionState, type SubInfo } from "@/lib/platform/subscription";
import type { ModuleOverrides } from "@/lib/modules/registry";
import { days, inr, PER } from "@/lib/platform/admin-format";

/**
 * Super admin read models (docs/19 §9): the dashboard, the businesses list, payments, PCs & keys and activity. All
 * from the control database. A business with its own database keeps its shops and bills there, so the list shows
 * what the control database knows about it (logins, PCs, plan) rather than opening every business's database.
 */

/** A plan's price per month, for "₹ / month" totals: quarterly ÷ 3, yearly ÷ 12, one-time 0. */
export function monthlyValue(price: string | number | null, period: string | null): Decimal {
  const p = new Decimal(price ?? 0);
  return period === "monthly" ? p : period === "quarterly" ? p.div(3) : period === "yearly" ? p.div(12) : new Decimal(0);
}

export type AdminBusinessRow = {
  id: number; name: string; created_at: string; is_active: boolean; subdomain: string | null;
  plan_id: number | null; plan: string | null; price: string | null; period: string | null; custom_price: boolean | null; grace_days: number | null;
  status: string | null; period_end: string | null; updates_until: string | null;
  data_kind: string | null; data_status: string | null; data_host: string | null;
  users: number; locations: number | null; pcs: number; owner: string | null; last_sale: string | null;
  sub: SubInfo;
};

/** What a company pays, as the Plan tab works it out (companyPrice): its own price or the plan's, and its shops. */
function paysOf(price: string | null, period: string | null, features: SubInfo["features"] | null, customPrice: string | null, customPeriod: string | null, moduleOverrides: ModuleOverrides | null) {
  if (price == null || period == null) return { price: null, period: null, custom_price: null };
  const p = companyPrice({ price, period, features }, { customPrice, customPeriod, moduleOverrides });
  return { price: p.price, period: p.period, custom_price: p.custom };
}
type PriceCols = { plan_price: string | null; plan_period: string | null; features: SubInfo["features"] | null; own_price: string | null; custom_period: string | null; module_overrides: ModuleOverrides | null };

export async function listBusinessesAdmin(): Promise<AdminBusinessRow[]> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const rows = await db.execute<Omit<AdminBusinessRow, "sub" | "price" | "period" | "custom_price"> & PriceCols>(sql`
    select b.id, b.name, b.created_at, b.is_active, b.subdomain,
      p.id as plan_id, p.name as plan, p.price::text as plan_price, p.period as plan_period, p.features, sub.custom_price::text as own_price, sub.custom_period, sub.module_overrides,
      p.grace_days, sub.status, sub.period_end, sub.updates_until,
      td.kind as data_kind, td.status as data_status, td.host as data_host,
      -- its own database: count its logins here; in this database: its users
      case when td.kind = 'cloud' then (select count(*)::int from login_directory ld where ld.business_id = b.id)
           else (select count(*)::int from users u where u.business_id = b.id and u.deleted_at is null and u.is_active) end as users,
      case when td.business_id is null then (select count(*)::int from locations l where l.business_id = b.id and l.deleted_at is null) end as locations,
      (select count(*)::int from devices d where d.business_id = b.id and d.revoked_at is null) as pcs,
      (select u.email from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where u.business_id = b.id and r.is_system and u.deleted_at is null order by u.id limit 1) as owner,
      case when td.business_id is null then (select max(d.doc_date)::text from documents d where d.business_id = b.id and d.type = 'sale' and d.status = 'final') end as last_sale
    from businesses b left join subscriptions sub on sub.business_id = b.id left join plans p on p.id = sub.plan_id
      left join tenant_databases td on td.business_id = b.id
    order by b.id desc`);
  // a business with its own database: its first login is the owner (Supabase Auth lives in this database; not in tests)
  const owners = new Map<number, string>();
  if (rows.some((r) => !r.owner && r.data_kind === "cloud")) {
    try {
      const found = await db.execute<{ business_id: number; email: string }>(sql`
        select distinct on (ld.business_id) ld.business_id, au.email from login_directory ld join auth.users au on au.id = ld.auth_user_id order by ld.business_id, ld.created_at`);
      for (const f of found) owners.set(Number(f.business_id), f.email);
    } catch { /* no auth schema */ }
  }
  return rows.map(({ plan_price, plan_period, features, own_price, custom_period, module_overrides, ...r }) => ({
    // bigint columns come back from raw SQL as strings
    ...r, ...paysOf(plan_price, plan_period, features, own_price, custom_period, module_overrides), id: Number(r.id), plan_id: r.plan_id == null ? null : Number(r.plan_id), owner: r.owner ?? owners.get(Number(r.id)) ?? null,
    sub: subscriptionState(r.status ? { status: r.status, periodEnd: r.period_end } : null, r.plan ? { name: r.plan, graceDays: r.grace_days ?? 0, features: {} } : null),
  }));
}

/** The counts on the top band's Businesses tab: how many, and how many have a payment due (period ended, still in grace). */
export async function adminCounts(): Promise<{ businesses: number; due: number; databases: number }> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const [c] = await db.execute<{ n: number; due: number }>(sql`
    select count(*)::int as n,
      count(*) filter (where b.is_active and sub.status in ('active', 'trial') and sub.period_end < now()
        and sub.period_end + make_interval(days => p.grace_days) >= now())::int as due
    from businesses b left join subscriptions sub on sub.business_id = b.id left join plans p on p.id = sub.plan_id`);
  return { businesses: Number(c?.n ?? 0), due: Number(c?.due ?? 0), databases: await databasesNeedingAHand(db) };
}

/** The count on the Databases menu (docs/29 §5a): main databases at 80% of their limit, full or failing log databases. */
async function databasesNeedingAHand(db: Awaited<ReturnType<typeof getControlDb>>): Promise<number> {
  try {
    const { limitDefaults } = await import("./db-size");
    const d = await limitDefaults();
    const [r] = await db.execute<{ n: number }>(sql`select count(*)::int as n from (
      select ds.business_id from database_sizes ds
        where ds.main_bytes >= 0.8 * coalesce(ds.limit_mb, ${d.mainLimitMb ?? null}::int) * 1048576
      union
      select business_id from log_databases where full or status in ('failed', 'needs_attention')) x`);
    return Number(r?.n ?? 0);
  } catch { return 0; } // before migration 0048
}

/** The businesses list's status tabs. */
export const STATUS_TABS = [
  ["all", "All"], ["paying", "Paying"], ["trial", "Trial"], ["due", "Payment due"], ["readonly", "Read-only"], ["off", "Switched off"], ["noplan", "No plan"],
] as const;
export type StatusTab = (typeof STATUS_TABS)[number][0];
export function inTab(r: AdminBusinessRow, tab: StatusTab): boolean {
  switch (tab) {
    case "paying": return r.is_active && r.sub.state === "active";
    case "trial": return r.is_active && r.sub.state === "trial";
    case "due": return r.is_active && r.sub.state === "past_due";
    case "readonly": return r.is_active && r.sub.readOnly;
    case "off": return !r.is_active;
    case "noplan": return r.is_active && r.sub.state === "unmanaged";
    default: return true;
  }
}

export type Attention = { businessId: number; business: string; detail: string; why: string; tone: "red" | "soft"; since: string | null; fix: "payment" | "database" | "plan" | "pcs" | "open" };

export async function adminDashboard() {
  const rows = await listBusinessesAdmin();
  const db = await getControlDb();
  const [money] = await db.execute<{ month_total: string; month_count: number }>(sql`
    select coalesce(sum(amount), 0)::text as month_total, count(*)::int as month_count from subscription_payments
    where paid_at >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`);
  const payments = await recentPayments(5);
  const quietPcs = await db.execute<{ business_id: number; business: string; name: string | null; last_seen_at: string | null }>(sql`
    select d.business_id, b.name as business, d.name, d.last_seen_at from devices d join businesses b on b.id = d.business_id
    where d.revoked_at is null and b.is_active and coalesce(d.last_seen_at, d.created_at) < now() - interval '10 days' order by d.last_seen_at nulls first limit 10`);
  const activity = await listActivity({ limit: 8 });

  const on = rows.filter((r) => r.is_active);
  const paying = on.filter((r) => r.sub.state === "active" || r.sub.state === "past_due");
  const due = on.filter((r) => r.sub.state === "past_due");
  const monthly = paying.reduce((a, r) => a.add(monthlyValue(r.price, r.period)), new Decimal(0));
  const outstanding = due.reduce((a, r) => a.add(r.price ?? 0), new Decimal(0));
  const plan = (r: AdminBusinessRow) => [r.plan, r.price && r.period ? `${inr(r.price)} / ${PER[r.period] ?? r.period}` : null].filter(Boolean).join(" · ");

  const attention: Attention[] = [
    ...due.map((r): Attention => ({ businessId: r.id, business: r.name, detail: plan(r), why: "Payment due", tone: "red", since: r.sub.periodEnd, fix: "payment" })),
    ...on.filter((r) => r.sub.state === "expired" || r.sub.state === "suspended").map((r): Attention => ({ businessId: r.id, business: r.name, detail: plan(r), why: r.sub.state === "expired" ? "Plan ended · read-only" : "Suspended · read-only", tone: "red", since: r.sub.graceUntil, fix: "payment" })),
    ...on.filter((r) => r.data_kind === "cloud" && (r.data_status === "needs_attention" || r.data_status === "failed")).map((r): Attention => ({ businessId: r.id, business: r.name, detail: `Own database · ${r.data_host ?? ""}`, why: r.data_status === "failed" ? "Database set-up failed" : "Database needs updating", tone: "soft", since: null, fix: "database" })),
    ...on.filter((r) => r.sub.state === "trial" && r.sub.daysLeft != null && r.sub.daysLeft <= 7).map((r): Attention => ({ businessId: r.id, business: r.name, detail: `Trial · ${r.plan}`, why: `Trial ends in ${days(r.sub.daysLeft)}`, tone: "soft", since: r.sub.periodEnd, fix: "plan" })),
    ...quietPcs.map((p): Attention => ({ businessId: Number(p.business_id), business: p.business, detail: p.name ?? "A PC", why: p.last_seen_at ? "PC not seen for 10+ days" : "PC never checked in", tone: "soft", since: p.last_seen_at, fix: "pcs" })),
  ];
  const renewing = on.filter((r) => r.sub.state === "active" && r.sub.daysLeft != null && r.sub.daysLeft <= 30).sort((a, b) => (a.sub.daysLeft ?? 0) - (b.sub.daysLeft ?? 0));
  const data = {
    own: rows.filter((r) => r.data_kind === "cloud").length,
    main: rows.filter((r) => !r.data_kind).length,
    offline: rows.filter((r) => r.data_kind === "offline").length,
    attention: rows.filter((r) => r.data_kind === "cloud" && r.data_status !== "ready").length,
  };
  return {
    rows, attention, renewing, payments, activity, data,
    kpi: {
      businesses: rows.length, newThisMonth: rows.filter((r) => new Date(r.created_at) >= startOfMonth()).length,
      paying: paying.length, monthly: monthly.toFixed(0),
      trial: on.filter((r) => r.sub.state === "trial").length, trialSoon: on.filter((r) => r.sub.state === "trial" && (r.sub.daysLeft ?? 99) <= 7).length,
      due: due.length, outstanding: outstanding.toFixed(0),
      off: rows.length - on.length,
      collected: money?.month_total ?? "0", collectedCount: money?.month_count ?? 0,
    },
  };
}

export type PaymentRow = { id: number; business_id: number; business: string; plan: string; amount: string; method: string; reference: string | null; paid_at: string; periods: number; period_end_after: string | null; note: string | null; by: string | null };

export async function recentPayments(limit = 200, q?: string): Promise<PaymentRow[]> {
  await requireSuperAdmin();
  const like = q?.trim() ? `%${q.trim()}%` : null;
  return [...await (await getControlDb()).execute<PaymentRow>(sql`
    select pay.id, b.id as business_id, b.name as business, p.name as plan, pay.amount::text as amount, pay.method, pay.reference, pay.paid_at, pay.periods,
           pay.period_end_after, pay.note, u.first_name as by
    from subscription_payments pay join subscriptions sub on sub.id = pay.subscription_id join businesses b on b.id = sub.business_id
      join plans p on p.id = sub.plan_id left join users u on u.id = pay.recorded_by
    ${like ? sql`where b.name ilike ${like} or pay.reference ilike ${like}` : sql``}
    order by pay.paid_at desc, pay.id desc limit ${limit}`)].map((r) => ({ ...r, id: Number(r.id), business_id: Number(r.business_id) }));
}

export async function paymentTotals() {
  await requireSuperAdmin();
  const [t] = await (await getControlDb()).execute<{ this_month: string; last_month: string; this_year: string }>(sql`
    with m as (select date_trunc('month', now() at time zone 'Asia/Kolkata') as start)
    select coalesce(sum(amount) filter (where paid_at >= (select start from m) at time zone 'Asia/Kolkata'), 0)::text as this_month,
           coalesce(sum(amount) filter (where paid_at >= ((select start from m) - interval '1 month') at time zone 'Asia/Kolkata' and paid_at < (select start from m) at time zone 'Asia/Kolkata'), 0)::text as last_month,
           coalesce(sum(amount) filter (where paid_at >= date_trunc('year', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'), 0)::text as this_year
    from subscription_payments`);
  return t ?? { this_month: "0", last_month: "0", this_year: "0" };
}

export type DeviceRow = { id: number; business_id: number; business: string; name: string | null; node_code: string | null; app_version: string | null; platform: string | null; activated_via: string; last_seen_at: string | null; revoked_at: string | null; created_at: string; quiet: boolean };
export type KeyRow = { id: number; business_id: number; business: string; hint: string; uses: number; uses_allowed: number; expires_at: string | null; note: string | null; revoked_at: string | null; created_at: string };

export async function listDevicesAndKeys() {
  await requireSuperAdmin();
  const db = await getControlDb();
  const devices = await db.execute<DeviceRow>(sql`
    select d.id, d.business_id, b.name as business, d.name, d.node_code, d.app_version, d.platform, d.activated_via, d.last_seen_at, d.revoked_at, d.created_at,
      (d.revoked_at is null and coalesce(d.last_seen_at, d.created_at) < now() - interval '10 days') as quiet
    from devices d join businesses b on b.id = d.business_id order by d.revoked_at nulls first, d.last_seen_at desc nulls last limit 500`);
  const keys = await db.execute<KeyRow>(sql`
    select k.id, k.business_id, b.name as business, k.hint, k.uses, k.uses_allowed, k.expires_at, k.note, k.revoked_at, k.created_at
    from activation_keys k join businesses b on b.id = k.business_id order by k.created_at desc limit 200`);
  const ids = <T extends { id: number; business_id: number }>(r: T): T => ({ ...r, id: Number(r.id), business_id: Number(r.business_id) });
  return { devices: [...devices].map(ids), keys: [...keys].map(ids) };
}

export type ActivityRow = {
  /** unique across the places a line can be (log-read.ts): use it as the React key */
  key: string;
  id: number; business_id: number; business: string | null; who: string | null; super_admin: boolean | null;
  entity: string; entity_id: number; action: string; changes: Record<string, unknown> | null; created_at: string;
  /** "platform": a super admin / platform line · "business": the business's own log (its staff, the system) */
  from: "platform" | "business";
};
type Line = { id: unknown; business_id: unknown; user_id: unknown; entity: string; entity_id: unknown; action: string; changes: Record<string, unknown> | null; created_at: string | Date };
const PLATFORM_ENTITIES = sql`('subscription', 'tenant_database', 'log_database', 'database_limits', 'cleanup', 'activation_key', 'device', 'plan', 'ai_connection', 'oauth_client')`;

/**
 * What super admins (and the platform itself) did, newest first — from the platform log (docs/29 §4): the control
 * database, lines waiting there, and the platform log database. With `businessLog`, that business's own log is mixed
 * in (what its staff and the system did), read from its main database and its log database.
 */
export async function listActivity({ businessId, limit = 100, businessLog = false }: { businessId?: number; limit?: number; businessLog?: boolean } = {}): Promise<ActivityRow[]> {
  await requireSuperAdmin();
  const control = await getControlDb();
  const only = businessId ? sql`and a.business_id = ${businessId}` : sql``;
  // control's audit_logs also holds the day-to-day lines of businesses kept there: only the platform's are taken;
  // everything in the platform log database is the platform's
  const platform = await overLog<Line>(0, control, (from, part) => part === "log"
    ? sql`select a.id, a.business_id, a.user_id, a.entity, a.entity_id, a.action, a.changes, a.created_at from ${from} where true ${only} order by a.created_at desc, a.id desc limit ${limit}`
    : sql`select a.id, a.business_id, a.user_id, a.entity, a.entity_id, a.action, a.changes, a.created_at from ${from} left join users u on u.id = a.user_id
        where (u.is_super_admin or a.user_id is null or a.entity in ${PLATFORM_ENTITIES}) ${only} order by a.created_at desc, a.id desc limit ${limit}`);
  // a key per physical place: a main database (control, or the business's own) or a log database (by owner)
  const tag = (where: string, owner: number, from: ActivityRow["from"]) => (p: { part: LogPart; rows: Line[] }) =>
    p.rows.map((r) => ({ ...r, key: p.part === "log" ? `log${owner}:${r.id}` : `${where}:${p.part}:${r.id}`, from }));
  const lists = platform.parts.map(tag("control", 0, "platform"));

  // the business's own log; its users live in its own database
  const staff = new Map<number, { who: string; superAdmin: boolean }>();
  if (businessLog && businessId) {
    try {
      await withBusiness(businessId, async () => {
        const db = await getDb();
        const where = (await currentTenant()) ? `b${businessId}` : "control"; // in the control database: the same rows as above
        const own = await overLog<Line>(businessId, db, (from) =>
          sql`select a.id, a.business_id, a.user_id, a.entity, a.entity_id, a.action, a.changes, a.created_at from ${from} where a.business_id = ${businessId} order by a.created_at desc, a.id desc limit ${limit}`);
        lists.push(...own.parts.map(tag(where, businessId, "business")));
        const ids = [...new Set(own.parts.flatMap((p) => p.rows.map((r) => Number(r.user_id))).filter((n) => n > 0))];
        if (ids.length) for (const u of await db.execute<{ id: string; first_name: string; is_super_admin: boolean }>(sql`select id::text, first_name, is_super_admin from users where id in (${idList(ids)})`)) staff.set(Number(u.id), { who: u.first_name, superAdmin: u.is_super_admin });
      });
    } catch { /* offline-only, being updated, unreachable: the platform lines are still shown */ }
  }

  // one line read twice (a business kept in the control database) is shown once
  const seen = new Set<string>();
  const { rows } = newestFirst(lists.map((l) => l.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)))), limit);

  // names: super admins and platform lines from the control database, the business's staff from its own
  const userIds = [...new Set(rows.filter((r) => r.from === "platform").map((r) => Number(r.user_id)).filter((n) => n > 0))];
  const bizIds = [...new Set(rows.map((r) => Number(r.business_id)).filter((n) => n > 0))];
  const users = new Map(userIds.length ? (await control.execute<{ id: string; first_name: string; is_super_admin: boolean }>(sql`select id::text, first_name, is_super_admin from users where id in (${idList(userIds)})`)).map((u) => [Number(u.id), { who: u.first_name, superAdmin: u.is_super_admin }]) : []);
  const names = new Map(bizIds.length ? (await control.execute<{ id: string; name: string }>(sql`select id::text, name from businesses where id in (${idList(bizIds)})`)).map((b) => [Number(b.id), b.name]) : []);
  return rows.map((r) => {
    const u = (r.from === "platform" ? users : staff).get(Number(r.user_id));
    return {
      key: r.key, id: Number(r.id), business_id: Number(r.business_id), business: names.get(Number(r.business_id)) ?? null,
      who: u?.who ?? null, super_admin: u?.superAdmin ?? null, entity: r.entity, entity_id: Number(r.entity_id), action: r.action,
      changes: r.changes, created_at: String(r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at), from: r.from,
    };
  });
}

/** "Recorded ₹1,500 · UPI" — an audit row in words. */
export function describeActivity(a: Pick<ActivityRow, "entity" | "action" | "changes">): string {
  const c = (a.changes ?? {}) as Record<string, unknown>;
  const key = `${a.entity}.${a.action}`;
  const words: Record<string, string> = {
    "business.created_by_super_admin": "created the business",
    "business.web_address_changed": "changed its web address",
    "business.switched_off": "switched the business off",
    "business.switched_on": "switched the business on",
    "subscription.plan_assigned": "set the plan",
    "subscription.locations_changed": c.to === "plan" ? "set its locations back to the plan's number" : `set its location limit to ${c.to}`,
    "subscription.location_price_changed": c.to ? `set its price per shop to ${inr(String(c.to))}` : "took its price per shop away",
    "location.added_by_admin": `added the shop ${c.name ?? ""}`.trim(),
    "location.turned_off_by_admin": `turned the shop ${c.name ?? ""} off`,
    "location.turned_on_by_admin": `turned the shop ${c.name ?? ""} on`,
    "subscription.payment_recorded": c.amount ? `recorded a payment of ${inr(String(c.amount))}` : "recorded a payment",
    "subscription.status_active": "reactivated the subscription",
    "subscription.status_suspended": "suspended the subscription",
    "subscription.status_cancelled": "cancelled the subscription",
    "tenant_database.moved": "moved it to its own database",
    "tenant_database.move_started_by": "started a move to its own database",
    "tenant_database.old_copy_removed": "removed the old copy",
    "tenant_database.migrated": "updated its database",
    "tenant_database.migration_failed": "tried to update its database (failed)",
    "tenant_database.address_changed": `changed the database address${c.to ? ` to ${c.to}` : ""}`,
    "log_database.set_up": `set up a log database${c.host ? ` on ${c.host}` : ""}`,
    "log_database.updated": "updated the log database",
    "log_database.update_failed": "tried to update the log database (failed)",
    "log_database.stopped": "stopped using the log database",
    "log_database.started": "started using the log database again",
    "log_database.removed": "removed the log database",
    "log_database.older_lines_copied": `copied ${c.moved ?? "older"} log lines into the log database`,
    "log_database.trimmed": `removed log lines from ${c.months ?? "old months"}${c.freedMb ? `, ${c.freedMb} MB` : ""}${c.where === "main" ? " (in the main database)" : ""}`,
    "log_database.limits_set": `set the log database limit${c.limitMb ? ` to ${c.limitMb} MB` : " to the default"}, keeping ${c.keepDays ?? "?"} days`,
    "database_limits.set": `set the database limit${c.limitMb ? ` to ${c.limitMb} MB` : " to the default"}`,
    "database_limits.defaults_set": "changed the default database limits",
    "database_limits.updated_all": `updated every database behind (${c.log ?? 0} log, ${c.main ?? 0} main${c.failed ? `, ${c.failed} failed` : ""})`,
    "log_database.old_log_copying": `copied ${c.copied ?? "some"} lines from the old log database (${c.left ?? "some"} to go)`,
    "log_database.old_log_copied": "copied the old log database's lines into the new one",
    "log_database.old_log_left": "left the old log database's lines where they are",
    "log_database.lines_moved_back": `moved ${c.moved ?? "the"} log lines back into the main database`,
    "cleanup.run": "cleaned up housekeeping data",
    "tenant_database.moved_to_new_database": `moved it to a new database${c.to ? ` on ${c.to}` : ""}`,
    "activation_key.created": "made an activation key",
    "activation_key.revoked": "withdrew an activation key",
    "device.activated": "activated a PC",
    "device.revoked": "removed a PC",
    "plan.created": "created a plan",
    "plan.updated": "changed a plan",
    "user.impersonate_start": "logged in as a user",
    "user.impersonate_end": "went back to Super admin",
    "user.password_reset_by_admin": "set a new password for a user",
    "user.activated_by_admin": "turned a user on",
    "user.deactivated_by_admin": "turned a user off",
    "ai_connection.disconnected": `disconnected the AI assistant ${c.name ?? ""}${c.reason ? ` — ${c.reason}` : ""}`,
    "ai_connection.disconnected_all": `disconnected all its AI assistants${c.count ? ` (${c.count})` : ""}${c.reason ? ` — ${c.reason}` : ""}`,
    "oauth_client.blocked": `blocked the AI app ${c.name ?? "?"}${c.reason ? ` — ${c.reason}` : ""}`,
    "oauth_client.unblocked": `unblocked the AI app ${c.name ?? "?"}`,
    "app_update.update_started": `started an update of the app${c.ref ? ` to ${c.ref}` : ""}`,
    "app_update.rollback_started": `rolled the app back${c.release ? ` to ${String(c.release).slice(-7)}` : ""}`,
  };
  return words[key] ?? `${a.entity.replace(/_/g, " ")}: ${a.action.replace(/_/g, " ")}`;
}

function startOfMonth() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); }

export type AdminDatabaseRow = {
  id: number; name: string; is_active: boolean;
  main_kind: string | null; main_status: string | null; main_host: string | null; main_version: number | null; main_error: string | null;
  log_status: string | null; log_host: string | null; log_version: number | null; log_error: string | null; log_error_at: string | null;
  main_bytes: number | null; main_estimated: boolean | null; main_limit_mb: number | null; log_in_main_bytes: number | null;
  log_bytes: number | null; log_limit_mb: number | null; log_full: boolean | null;
  log_waiting: number | null; log_last_write: string | null; log_copying: boolean | null;
};

/** Super admin › Databases (docs/29 §7): every business's main and log database, newest business first. */
export async function listDatabasesAdmin(): Promise<AdminDatabaseRow[]> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const rows = await db.execute<AdminDatabaseRow>(sql`
    select b.id, b.name, b.is_active,
      td.kind as main_kind, td.status as main_status, td.host as main_host, td.schema_version as main_version, td.last_error as main_error,
      ld.status as log_status, ld.host as log_host, ld.schema_version as log_version, ld.last_error as log_error, ld.last_error_at::text as log_error_at,
      ds.main_bytes, ds.main_estimated, ds.limit_mb as main_limit_mb, ds.log_bytes as log_in_main_bytes, ld.size_bytes as log_bytes, ld.limit_mb as log_limit_mb, ld.full as log_full,
      ld.waiting as log_waiting, ld.last_write_at::text as log_last_write, ld.copy_from_host is not null as log_copying
    from businesses b left join tenant_databases td on td.business_id = b.id left join log_databases ld on ld.business_id = b.id
      left join database_sizes ds on ds.business_id = b.id
    order by b.id desc`);
  const num = (v: unknown) => (v == null ? null : Number(v));
  return [...rows].map((r) => ({ ...r, id: Number(r.id), main_version: num(r.main_version), log_version: num(r.log_version), main_bytes: num(r.main_bytes), log_in_main_bytes: num(r.log_in_main_bytes), log_bytes: num(r.log_bytes), log_waiting: num(r.log_waiting) }));
}
