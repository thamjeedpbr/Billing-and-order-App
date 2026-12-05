import "server-only";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { rulesForCategory, pickRule } from "./tax";
import { syncVariantPrices } from "./variants";
import type { Tx } from "./stock";
import { cleanPrice, mapPriceHeader, priceFileHeader, type PriceColumn } from "@/lib/price-update-shape";

/**
 * Bulk price update (modules/pricing.md §Price update): every priced item — a product's main item / each variation,
 * and each variant that carries its own price — with its purchase price (exc tax), selling price (inc tax) and one
 * price per active price group. Edited in a grid (`applyPriceChanges`) or through a file round trip
 * (`priceExportRows` → `checkPriceFile` → `applyPriceFile`). Not a "use server" file: `app/(app)/inventory/prices/actions.ts`
 * wraps it. Variants that follow their main item's price are not listed; they are updated with it (syncVariantPrices).
 */

export type PriceRow = {
  variationId: number; productId: number; name: string; variation: string; sku: string; category: string | null; brand: string | null; unit: string | null; isActive: boolean;
  purchasePriceExc: string; sellPriceInc: string;
  /** price group id → price (a "percentage off default" price shows as the price it works out to) */
  prices: Record<string, string>;
};
export type PriceListQuery = { search?: string; categoryId?: number | null; brandId?: number | null; status?: "active" | "inactive" | "all"; sort?: string; page?: number; pageSize?: number };
export const priceQuerySchema = z.object({
  search: z.string().max(200).optional(), categoryId: z.coerce.number().int().nullable().optional(), brandId: z.coerce.number().int().nullable().optional(),
  status: z.enum(["active", "inactive", "all"]).optional(), sort: z.string().max(40).optional(),
});
export type PriceGroupCol = { id: number; name: string };

export async function priceGroupsOf(db: Tx, bid: number): Promise<PriceGroupCol[]> {
  return db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups)
    .where(and(eq(s.priceGroups.businessId, bid), eq(s.priceGroups.isActive, true), isNull(s.priceGroups.deletedAt))).orderBy(asc(s.priceGroups.name), asc(s.priceGroups.id));
}

export async function priceFilterOptions(db: Tx, session: Session) {
  assertServerSession(session);
  const bid = session.business!.id;
  const [categories, brands, groups] = await Promise.all([
    db.select({ id: s.categories.id, name: s.categories.name }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(asc(s.categories.name)),
    db.select({ id: s.brands.id, name: s.brands.name }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt))).orderBy(asc(s.brands.name)),
    priceGroupsOf(db, bid),
  ]);
  return { categories, brands, groups };
}

/** Variants that follow their core item's price are not priced on their own. */
const OWN_PRICED = sql`(v.base_variation_id is null or v.own_price)`;
const GROUP_PRICE = sql`case when vp.price_type = 'percentage' then round(v.sell_price_inc * (100 - vp.value) / 100, 2) else vp.value end`;

function listWhere(bid: number, q: PriceListQuery): SQL {
  const c: SQL[] = [sql`p.business_id = ${bid}`, sql`p.deleted_at is null`, sql`v.deleted_at is null`, OWN_PRICED];
  const term = q.search?.trim();
  if (term) { const like = `%${term}%`; c.push(sql`(p.name ilike ${like} or p.name_ar ilike ${like} or v.sku ilike ${like} or v.barcode ilike ${like} or (v.name <> 'DEFAULT' and v.name ilike ${like}))`); }
  if (q.categoryId) c.push(sql`p.category_id = ${q.categoryId}`);
  if (q.brandId) c.push(sql`p.brand_id = ${q.brandId}`);
  if (q.status !== "all") c.push(sql`p.is_active = ${q.status !== "inactive"}`);
  return sql.join(c, sql` and `);
}

function listOrder(sort: string | undefined, canPurchase: boolean): SQL {
  const key = (sort ?? "name").replace(/^-/, ""), dir = sort?.startsWith("-") ? sql`desc` : sql`asc`;
  const g = /^g(\d+)$/.exec(key);
  const expr = g ? sql`(select ${GROUP_PRICE} from variation_prices vp where vp.variation_id = v.id and vp.price_group_id = ${Number(g[1])})`
    : key === "sku" ? sql`v.sku` : key === "category" ? sql`c.name` : key === "brand" ? sql`b.name`
    : key === "purchase" && canPurchase ? sql`v.purchase_price_exc` : key === "sell" ? sql`v.sell_price_inc` : sql`lower(p.name)`;
  return sql`${expr} ${dir} nulls last, lower(p.name), v.base_variation_id nulls first, v.id`;
}

type RawRow = { vid: number; pid: number; name: string; variation: string; ptype: string; variant: boolean; sku: string; category: string | null; brand: string | null; unit: string | null; active: boolean; pur: string; sell: string; prices: Record<string, string> | null };
const toRow = (r: RawRow, canPurchase: boolean): PriceRow => ({
  variationId: Number(r.vid), productId: Number(r.pid), name: r.name,
  variation: r.ptype === "single" && !r.variant ? "" : r.variation === "DEFAULT" ? "" : r.variation,
  sku: r.sku, category: r.category, brand: r.brand, unit: r.unit, isActive: r.active,
  purchasePriceExc: canPurchase ? r.pur : "", sellPriceInc: r.sell, prices: r.prices ?? {},
});

async function selectRows(db: Tx, bid: number, q: PriceListQuery, canPurchase: boolean, limit: number, offset: number) {
  const rows = await db.execute<RawRow>(sql`
    select v.id as vid, v.product_id as pid, p.name, v.name as variation, p.type as ptype, v.base_variation_id is not null as variant, v.sku,
      c.name as category, b.name as brand, u.short_name as unit, p.is_active as active, v.purchase_price_exc::text as pur, v.sell_price_inc::text as sell,
      (select json_object_agg(vp.price_group_id::text, (${GROUP_PRICE})::text) from variation_prices vp join price_groups g on g.id = vp.price_group_id
        where vp.variation_id = v.id and g.deleted_at is null) as prices
    from variations v join products p on p.id = v.product_id
      left join categories c on c.id = p.category_id left join brands b on b.id = p.brand_id left join units u on u.id = p.unit_id
    where ${listWhere(bid, q)}
    order by ${listOrder(q.sort, canPurchase)}
    limit ${limit} offset ${offset}`);
  return rows.map((r) => toRow(r, canPurchase));
}

/** One page of the grid. */
export async function listPriceRows(db: Tx, session: Session, q: PriceListQuery) {
  assertServerSession(session);
  const bid = session.business!.id, canPurchase = can(session, "product.view_purchase_price");
  const page = Math.max(1, q.page ?? 1), pageSize = Math.min(200, q.pageSize ?? 30);
  const [rows, cnt] = await Promise.all([
    selectRows(db, bid, q, canPurchase, pageSize, (page - 1) * pageSize),
    db.execute<{ n: number }>(sql`select count(*)::int as n from variations v join products p on p.id = v.product_id where ${listWhere(bid, q)}`),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export const PRICE_EXPORT_MAX = 20_000;
/** Every row matching the filters, as the file the user edits (header + rows). Prices are numbers so Excel can work on them. */
export async function priceExportRows(db: Tx, session: Session, q: PriceListQuery) {
  assertServerSession(session);
  const bid = session.business!.id, canPurchase = can(session, "product.view_purchase_price");
  const [groups, rows] = await Promise.all([priceGroupsOf(db, bid), selectRows(db, bid, q, canPurchase, PRICE_EXPORT_MAX, 0)]);
  const n = (v: string | undefined) => (v == null || v === "" ? null : Number(new Decimal(v).toDecimalPlaces(4).toString()));
  return {
    header: priceFileHeader(groups, canPurchase),
    rows: rows.map((r) => [r.name, r.variation, r.sku, r.category ?? "", r.brand ?? "", ...(canPurchase ? [n(r.purchasePriceExc)] : []), n(r.sellPriceInc), ...groups.map((g) => n(r.prices[String(g.id)]))]),
  };
}

// ---------- applying changes ----------

const priceStr = z.string().max(40).refine((v) => cleanPrice(v).ok, "Price must be a number (0 or more)").transform((v) => (cleanPrice(v) as { value: string }).value);
export const priceChangeSchema = z.object({
  variationId: z.coerce.number().int().positive(),
  purchasePriceExc: priceStr.refine((v) => v !== "", "Purchase price can't be empty").optional(),
  sellPriceInc: priceStr.refine((v) => v !== "", "Selling price can't be empty").optional(),
  /** price group id → price; "" or null = no special price (the default applies) */
  prices: z.record(z.string().regex(/^\d+$/), z.union([priceStr, z.null()])).optional(),
});
export type PriceChange = z.infer<typeof priceChangeSchema>;
export const priceChangesSchema = z.object({ changes: z.array(priceChangeSchema).min(1, "Nothing to save").max(5000, "Save at most 5,000 rows at a time") });

async function nominalRate(tx: Tx, bid: number, taxCategoryId: number | null, cache: Map<number, Decimal>) {
  if (!taxCategoryId) return new Decimal(1);
  if (!cache.has(taxCategoryId)) {
    const r = pickRule(await rulesForCategory(tx as never, bid, taxCategoryId), { supplyType: "intra_state", customerType: "unregistered", locationId: null, date: new Date().toISOString().slice(0, 10) });
    cache.set(taxCategoryId, new Decimal(1).plus(new Decimal(r ? r.components.reduce((a, c) => a + c.rate, 0) : 0).div(100)));
  }
  return cache.get(taxCategoryId)!;
}

/**
 * Write a set of price changes in the caller's transaction: base prices (ex/inc tax and margin worked out as the
 * product form does) and price-group prices (stored as fixed prices). Then variants following these items are synced.
 * Returns how many products / rows changed.
 */
export async function applyPriceChanges(tx: Tx, session: Session, changes: PriceChange[], source: "grid" | "file") {
  assertServerSession(session);
  const bid = session.business!.id;
  if (!can(session, "product.edit_prices")) throw new AppError("You need permission to edit prices (product.edit_prices)");
  const ids = [...new Set(changes.map((c) => c.variationId))];
  if (ids.length !== changes.length) throw new AppError("The same item is in the changes twice");
  if (changes.some((c) => c.purchasePriceExc != null) && !can(session, "product.view_purchase_price")) throw new AppError("You can't change purchase prices (product.view_purchase_price)");
  const cur = await tx.execute<{ id: number; pid: number; pur: string; sell: string; tax: number | null }>(sql`
    select v.id, v.product_id as pid, v.purchase_price_exc::text as pur, v.sell_price_inc::text as sell, p.tax_category_id as tax
    from variations v join products p on p.id = v.product_id
    where v.id in ${ids} and p.business_id = ${bid} and p.deleted_at is null and v.deleted_at is null and ${OWN_PRICED}`);
  const byId = new Map(cur.map((r) => [Number(r.id), r]));
  if (byId.size !== ids.length) throw new AppError("Some of these items were changed or removed meanwhile — reload the list and try again");
  const groupIds = [...new Set(changes.flatMap((c) => Object.keys(c.prices ?? {}).map(Number)))];
  if (groupIds.length) {
    const ok = await tx.execute<{ id: number }>(sql`select id from price_groups where business_id = ${bid} and deleted_at is null and id in ${groupIds}`);
    if (ok.length !== groupIds.length) throw new AppError("A price group was removed meanwhile — reload the list and try again");
  }
  const rates = new Map<number, Decimal>();
  const base: SQL[] = [];
  const groupDel: SQL[] = [], groupIns: SQL[] = [];
  const products = new Map<number, PriceChange[]>();
  for (const c of changes) {
    const v = byId.get(c.variationId)!, pid = Number(v.pid);
    products.set(pid, [...(products.get(pid) ?? []), c]);
    if (c.purchasePriceExc != null || c.sellPriceInc != null) {
      const f = await nominalRate(tx, bid, v.tax == null ? null : Number(v.tax), rates);
      const pur = new Decimal(c.purchasePriceExc ?? v.pur), sell = new Decimal(c.sellPriceInc ?? v.sell), sellExc = sell.div(f);
      const profit = pur.gt(0) ? sellExc.minus(pur).div(pur).mul(100) : new Decimal(0);
      base.push(sql`(${c.variationId}::bigint, ${pur.toFixed(4)}::numeric, ${pur.mul(f).toFixed(4)}::numeric, ${sellExc.toFixed(4)}::numeric, ${sell.toFixed(4)}::numeric, ${profit.toFixed(4)}::numeric)`);
    }
    for (const [g, price] of Object.entries(c.prices ?? {})) {
      groupDel.push(sql`(${c.variationId}::bigint, ${Number(g)}::bigint)`);
      if (price != null && price !== "") groupIns.push(sql`(${c.variationId}::bigint, ${Number(g)}::bigint, 'fixed', ${new Decimal(price).toFixed(4)}::numeric)`);
    }
  }
  // in slices, so a few thousand rows stay well under Postgres' parameter limit
  for (const part of slices(base, 1500)) await tx.execute(sql`
    update variations v set purchase_price_exc = x.pe, purchase_price_inc = x.pi, sell_price_exc = x.se, sell_price_inc = x.si, profit_percent = x.pp, updated_at = now()
    from (values ${sql.join(part, sql`, `)}) as x(id, pe, pi, se, si, pp) where v.id = x.id`);
  for (const part of slices(groupDel, 3000)) await tx.execute(sql`
    delete from variation_prices vp using (values ${sql.join(part, sql`, `)}) as x(vid, gid) where vp.variation_id = x.vid and vp.price_group_id = x.gid`);
  for (const part of slices(groupIns, 2000)) await tx.execute(sql`insert into variation_prices (variation_id, price_group_id, price_type, value) values ${sql.join(part, sql`, `)}`);
  await syncVariantPrices(tx, [...products.keys()]);
  await logEvent(tx, [...products].map(([pid, cs]) => ({ businessId: bid, userId: session.user.id, entity: "product", entityId: pid, action: "prices_updated", changes: { source: `price_update_${source}`, variations: cs } })));
  return { products: products.size, rows: changes.length };
}
function slices<T>(a: T[], n: number): T[][] { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; }

// ---------- file check ----------

export type FileCurrent = { variationId: number; productId: number; name: string; follows: boolean; purchasePriceExc: string; sellPriceInc: string; prices: Record<string, string> };
export type FieldChange = { field: string; label: string; from: string; to: string };
export type PriceFileCheck = { row: number; sku: string; name: string; action: "change" | "same" | "error"; changes: FieldChange[]; errors: string[]; change?: PriceChange };
export const priceFileSchema = z.object({
  table: z.array(z.array(z.string().max(500)).max(300)).min(2, "The file has no rows under the header").max(20_001, "Upload at most 20,000 rows at a time"),
});

const eqMoney = (a: string, b: string) => new Decimal(a).eq(new Decimal(b));
const show = (v: string) => (v === "" ? "—" : new Decimal(v).toDecimalPlaces(4).toString());

/**
 * Check every row of an uploaded file against the current prices (pure — the tests call it directly). Rows match on
 * SKU; a blank price cell leaves that price; a blank price-group cell removes that group's price.
 */
export function checkPriceRows(table: string[][], groups: PriceGroupCol[], current: Map<string, FileCurrent>, opts: { canPurchase: boolean }): { columns: PriceColumn[]; ignored: string[]; rows: PriceFileCheck[] } {
  const header = table[0] ?? [];
  let columns = mapPriceHeader(header, groups);
  const ignored: string[] = [];
  if (!opts.canPurchase && columns.includes("purchase")) { columns = columns.map((c) => (c === "purchase" ? "" : c)); ignored.push("Purchase price (you can't change purchase prices)"); }
  if (!columns.includes("sku")) throw new AppError("The file needs a SKU column — download the current prices to get the right columns");
  if (!columns.some((c) => c && c !== "sku")) throw new AppError("No price columns found — keep the column names as they are in the downloaded file");
  header.forEach((h, i) => { if (!columns[i] && h.trim() && !["name", "variation", "category", "brand", "purchase price (exc tax)"].includes(h.trim().toLowerCase())) ignored.push(h.trim()); });
  const label = new Map<string, string>([["purchase", "Purchase"], ["sell", "Selling"], ...groups.map((g) => [`g:${g.id}`, g.name] as [string, string])]);
  const seen = new Map<string, number>();
  const rows = table.slice(1).map((cells, i): PriceFileCheck => {
    const row = i + 2; // the spreadsheet row number (header is row 1)
    const get = (c: PriceColumn) => { const at = columns.indexOf(c); return at < 0 ? undefined : (cells[at] ?? "").trim(); };
    const sku = get("sku") ?? "", errors: string[] = [], changes: FieldChange[] = [];
    const k = sku.toLowerCase(), cur = k ? current.get(k) : undefined;
    if (!sku) errors.push("SKU is empty");
    else if (seen.has(k)) errors.push(`SKU ${sku} is also on row ${seen.get(k)}`);
    else if (!cur) errors.push(`No product with SKU ${sku}`);
    else if (cur.follows) errors.push(`${sku} follows its main item's price — change the main item instead`);
    if (k && !seen.has(k)) seen.set(k, row);
    const change: PriceChange = { variationId: cur?.variationId ?? 0 };
    for (const col of columns) {
      if (!col || col === "sku") continue;
      const raw = get(col)!, p = cleanPrice(raw);
      if (!p.ok) { errors.push(`${label.get(col)}: "${raw}" is not a price`); continue; }
      if (!cur || cur.follows) continue;
      if (col === "purchase" || col === "sell") {
        if (p.value === "") continue; // blank = leave it
        const was = col === "purchase" ? cur.purchasePriceExc : cur.sellPriceInc;
        if (!eqMoney(was, p.value)) { changes.push({ field: col, label: label.get(col)!, from: show(was), to: show(p.value) }); if (col === "purchase") change.purchasePriceExc = p.value; else change.sellPriceInc = p.value; }
      } else {
        const gid = col.slice(2), was = cur.prices[gid] ?? "";
        const same = p.value === "" ? was === "" : was !== "" && eqMoney(was, p.value);
        if (!same) { changes.push({ field: col, label: label.get(col)!, from: show(was), to: p.value === "" ? "— (default price)" : show(p.value) }); (change.prices ??= {})[gid] = p.value === "" ? null : p.value; }
      }
    }
    const name = cur?.name ?? "";
    if (errors.length) return { row, sku, name, action: "error", changes: [], errors };
    return changes.length ? { row, sku, name, action: "change", changes, errors, change } : { row, sku, name, action: "same", changes, errors };
  });
  return { columns, ignored, rows };
}

async function loadCurrent(tx: Tx, bid: number, skus: string[]): Promise<Map<string, FileCurrent>> {
  const out = new Map<string, FileCurrent>();
  const list = [...new Set(skus.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  for (const part of slices(list, 2000)) {
    const r = await tx.execute<{ vid: number; pid: number; sku: string; name: string; variation: string; ptype: string; variant: boolean; follows: boolean; pur: string; sell: string; prices: Record<string, string> | null }>(sql`
      select v.id as vid, v.product_id as pid, lower(v.sku) as sku, p.name, v.name as variation, p.type as ptype, v.base_variation_id is not null as variant,
        not ${OWN_PRICED} as follows, v.purchase_price_exc::text as pur, v.sell_price_inc::text as sell,
        (select json_object_agg(vp.price_group_id::text, (${GROUP_PRICE})::text) from variation_prices vp where vp.variation_id = v.id) as prices
      from variations v join products p on p.id = v.product_id
      where p.business_id = ${bid} and p.deleted_at is null and v.deleted_at is null and lower(v.sku) in ${part}`);
    for (const x of r) out.set(x.sku, {
      variationId: Number(x.vid), productId: Number(x.pid), follows: x.follows, purchasePriceExc: x.pur, sellPriceInc: x.sell, prices: x.prices ?? {},
      name: (x.ptype === "single" && !x.variant) || x.variation === "DEFAULT" ? x.name : `${x.name} — ${x.variation}`,
    });
  }
  return out;
}

async function checkFile(tx: Tx, session: Session, table: string[][]) {
  assertServerSession(session);
  const bid = session.business!.id;
  const groups = await priceGroupsOf(tx, bid);
  const skuAt = mapPriceHeader(table[0] ?? [], groups).indexOf("sku");
  const current = await loadCurrent(tx, bid, skuAt < 0 ? [] : table.slice(1).map((r) => r[skuAt] ?? ""));
  return checkPriceRows(table, groups, current, { canPurchase: can(session, "product.view_purchase_price") });
}
const summary = (c: Awaited<ReturnType<typeof checkFile>>) => ({
  ignored: c.ignored,
  rows: c.rows.filter((r) => r.action !== "same").map(({ change: _c, ...r }) => r),
  change: c.rows.filter((r) => r.action === "change").length, same: c.rows.filter((r) => r.action === "same").length, errors: c.rows.filter((r) => r.action === "error").length,
});

/** Preview: what each row would change (rows with no change are only counted). */
export async function previewPriceFile(tx: Tx, session: Session, table: string[][]) { return summary(await checkFile(tx, session, table)); }

/** Apply the rows that check out, in the caller's transaction (rows with problems are skipped and reported). */
export async function applyPriceFile(tx: Tx, session: Session, table: string[][]) {
  const c = await checkFile(tx, session, table);
  const changes = c.rows.filter((r) => r.action === "change").map((r) => r.change!);
  const done = changes.length ? await applyPriceChanges(tx, session, changes, "file") : { products: 0, rows: 0 };
  return { ...summary(c), applied: done };
}
