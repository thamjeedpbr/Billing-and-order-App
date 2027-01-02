import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { seesAllBranches } from "@/lib/auth/locations";
import type { Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { ReportFilters, Cell, Row } from "./types";
import { shopClock, shopDate, shopDayBegins } from "@/lib/shop-day";
export { sumRows } from "./format";

/**
 * SQL building blocks every report shares. All three rules from the lane report apply everywhere:
 *   • windows are two starts of the shop's day on its own clock, `f.dayStart` (timestamptz columns, UTC session);
 *   • every query filters by business_id first;
 *   • location scope is the user's unless they may see every location.
 */

/** `[lo, hi)` bounds for an inclusive local-date window. Empty from/to = open on that side. */
export function window(f: ReportFilters, col: SQL | string): SQL {
  const c = typeof col === "string" ? sql.raw(col) : col;
  const parts: SQL[] = [];
  if (f.from) parts.push(sql`${c} >= ${dayBegins(f, sql`${f.from}::date`)}`);
  if (f.to) parts.push(sql`${c} < ${dayBegins(f, sql`${f.to}::date + 1`)}`);
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}

/** Money only (alias `p` on payments): a bill paid with loyalty points brought nothing in (modules/loyalty.md §7a). */
export const REAL_MONEY = sql`not exists (select 1 from payment_methods lm where lm.id = p.payment_method_id and lm.kind = 'loyalty')`;

/**
 * What one unit of a sale line took out of stock, in the units its batches are kept in. Normally the line's pack size;
 * a cut / prepared item takes factor × from another product ("stock comes from"), which only its stock movement knows.
 * An allocation's quantity divided by this is the quantity sold, so price × that is its true share of the line.
 */
export const lineStockUnits = (line: string): SQL => { const l = sql.raw(line); return sql`coalesce((select -sum(mu.quantity) / nullif(${l}.quantity, 0) from stock_movements mu
  where mu.document_line_id = ${l}.id and mu.type = 'sale' having sum(mu.quantity) < 0), nullif(${l}.unit_multiplier, 0))`; };

/**
 * What one stock unit of a sale line was sold for: before tax, after the line's own discount and its share of the
 * bill's discount. `line` / `doc` are the aliases of document_lines and documents.
 */
export const saleNetPerStockUnit = (line: string, doc: string): SQL => { const l = sql.raw(line), d = sql.raw(doc); return sql`(${l}.unit_price_exc / ${lineStockUnits(line)}) * (1 - coalesce(
  (${d}.discount_amount - case when ${d}.discount_amount > 0 then greatest(coalesce((select sum(x.quantity * x.unit_tax) from document_lines x where x.document_id = ${d}.id), 0) - ${d}.tax_amount, 0) else 0 end)
  / nullif((select sum(x.quantity * x.unit_price_exc) from document_lines x where x.document_id = ${d}.id), 0), 0))`; };

/** Same for a plain `date` column (due_date, expiry_date). */
export function dateWindow(f: ReportFilters, col: string): SQL {
  const c = sql.raw(col);
  const parts: SQL[] = [];
  if (f.from) parts.push(sql`${c} >= ${f.from}::date`);
  if (f.to) parts.push(sql`${c} <= ${f.to}::date`);
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}

/** The shop day of a timestamptz as a `date`, its clock for month / week buckets, and when a day begins. */
export const dayDate = (f: ReportFilters, col: string) => shopDate(sql.raw(col), f.tz, f.dayStart ?? 0);
export const dayClock = (f: ReportFilters, col: string) => shopClock(sql.raw(col), f.tz, f.dayStart ?? 0);
export const dayBegins = (f: ReportFilters, date: SQL) => shopDayBegins(date, f.tz, f.dayStart ?? 0);
/** The same day as text `YYYY-MM-DD`. */
export const localDay = (f: ReportFilters, col: string) => sql`${dayDate(f, col)}::text`;

/**
 * Location scope for a nullable `location_id` column. A chosen location wins; otherwise a user without
 * `location.access_all` / `report.view_all_locations` sees only their own locations.
 */
export function locScope(session: Session, f: ReportFilters, col: string): SQL {
  const c = sql.raw(col);
  if (f.locationId) return sql`${c} = ${f.locationId}`;
  if (seesAllBranches(session)) return sql`true`;
  return sql`${c} in ${inList(session.locationIds)}`;
}

/**
 * Payment accounts a user's reports cover: shared accounts (no location) and their own shops' accounts, unless they
 * see every location. `col` is a payment_accounts.location_id column like `pa.location_id`.
 */
export function accountScope(session: Session, col: string): SQL {
  if (seesAllBranches(session)) return sql`true`;
  const c = sql.raw(col);
  return sql`(${c} is null or ${c} in ${inList(session.locationIds)})`;
}

export function inList(ids: number[]): SQL {
  return ids.length ? sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`(-1)`;
}

/** Guard a groupBy / kind param against the allowed set (never interpolate user text as SQL). */
export function pick<T extends string>(v: string | undefined, allowed: readonly T[], d: T): T {
  return (allowed as readonly string[]).includes(v ?? "") ? (v as T) : d;
}

/** Rows a CSV export reads (the screen shows each report's own cap). */
export const EXPORT_MAX = 50_000;

/**
 * A report query that can return more rows than the screen shows. The first `max` rows come back for the table (the
 * export asks for more: `f.rowCap`). When there are more, `all` is every row of the window but only the `keep` columns
 * — enough for the KPI tiles, and for runReport to sum the totals row (return it as `whole`) — so the figures cover the
 * whole window, not the rows shown. Reading only those columns lets Postgres skip the expensive ones.
 * `base` is the whole query, order included, without a limit. When nothing was cut, `all` is `rows` and `whole` is unset.
 */
export async function capRows(f: ReportFilters, base: SQL, max: number, keep: string[]): Promise<{ rows: Row[]; all: Row[]; truncated: boolean; whole?: Row[] }> {
  const db = await getDb();
  const cap = f.rowCap ?? max;
  const rows = [...await db.execute<Row>(sql`${base} limit ${cap + 1}`)];
  if (rows.length <= cap) return { rows, all: rows, truncated: false };
  rows.length = cap;
  const cols = keep.length ? sql.join(keep.map((k) => sql.identifier(k)), sql`, `) : sql`1 as one`;
  const all = [...await db.execute<Row>(sql`select ${cols} from (${base}) q`)];
  return { rows, all, truncated: true, whole: all };
}

export const n2 = (v: Cell) => Number(v ?? 0).toFixed(2);
/** Leaves out expense documents that bought a shop asset (Fixed Assets, not a cost). The tax reports keep them: their tax is claimed like any other. Alias `d`. */
export const NOT_ASSET = sql`d.asset_ledger_id is null`;
export const userName = (alias: string) => sql.raw(`${alias}.first_name || coalesce(' ' || ${alias}.last_name, '')`);

/** Locations the user may pick from in the toolbar. */
export async function reportLocations(session: Session) {
  const db = await getDb();
  const all = seesAllBranches(session);
  const rows = await db.execute<{ id: number; name: string }>(sql`
    select id, name from locations where business_id = ${session.business!.id} and deleted_at is null and is_active
    ${all ? sql`` : sql`and id in ${inList(session.locationIds)}`} order by name`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

/** Option lists shared by several reports' param selects. */
export async function optionRows(session: Session, table: "categories" | "brands" | "customer_groups" | "expense_categories" | "payment_accounts" | "payment_methods" | "users" | "kitchen_stations") {
  const db = await getDb(); const bid = session.business!.id;
  const q = table === "users"
    ? sql`select id, ${userName("u")} as name from users u where u.business_id = ${bid} and u.deleted_at is null and u.is_active order by 2`
    : table === "kitchen_stations"
    ? sql`select id, name from kitchen_stations where business_id = ${bid} order by name`
    : table === "payment_accounts"
    ? sql`select id, name from payment_accounts pa where business_id = ${bid} and deleted_at is null and ${accountScope(session, "pa.location_id")} order by name`
    : sql`select id, name from ${sql.raw(table)} where business_id = ${bid} and deleted_at is null order by name`;
  const rows = await db.execute<{ id: number; name: string }>(q);
  return rows.map((r) => ({ value: String(r.id), label: r.name }));
}
