import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { normaliseSerial } from "@/lib/serials";
import { SERIAL_STATUSES, type SerialStatus } from "@/lib/db/schema";
import { stockTargetsFor, type Tx } from "./stock";

/** Where an IMEI / serial is (docs/25 M0): one row, matched on IMEI 1 or IMEI 2. Read-only. */
export type SerialRow = {
  id: number; serialNumber: string; serial2: string | null; status: SerialStatus;
  productId: number; variationId: number; productName: string; variationName: string; sku: string;
  locationId: number | null; locationName: string | null;
  unitCost: string | null; warrantyUntil: string | null; receivedAt: string | null; soldAt: string | null;
  saleDocId: number | null; saleDocNo: string | null; customerName: string | null; customerMobile: string | null;
  sellPriceInc: string;
};

export async function findSerial(session: Session, q: string): Promise<SerialRow | null> {
  assertServerSession(session);
  const n = normaliseSerial(q);
  if (n.length < 4) return null;
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<SerialRow>(sql`
    select ps.id::int as id, ps.serial_number as "serialNumber", ps.serial_2 as "serial2", ps.status,
           ps.product_id::int as "productId", ps.variation_id::int as "variationId", p.name as "productName", v.name as "variationName", v.sku,
           ps.location_id::int as "locationId", l.name as "locationName",
           ps.unit_cost::text as "unitCost", ps.warranty_until::text as "warrantyUntil", ps.received_at::text as "receivedAt", ps.sold_at::text as "soldAt",
           d.id::int as "saleDocId", d.doc_no as "saleDocNo", c.display_name as "customerName", c.mobile as "customerMobile",
           v.sell_price_inc::text as "sellPriceInc"
      from product_serials ps
      join products p on p.id = ps.product_id
      join variations v on v.id = ps.variation_id
      left join locations l on l.id = ps.location_id
      left join document_lines dl on dl.id = ps.sale_line_id
      left join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
     where ps.business_id = ${bid} and (ps.serial_number = ${n} or ps.serial_2 = ${n})
     order by (ps.serial_number = ${n}) desc limit 1`);
  const r = rows[0];
  if (!r) return null;
  return can(session, "product.view_purchase_price") ? r : { ...r, unitCost: null };
}

export type SerialEvent = { id: number; event: string; at: string; fromStatus: string | null; toStatus: string | null; locationName: string | null; documentId: number | null; docNo: string | null; docType: string | null; userName: string | null; note: string | null };

/** The append-only history of one serial, newest first. */
export async function serialHistory(session: Session, serialId: number): Promise<SerialEvent[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<SerialEvent>(sql`
    select e.id::int as id, e.event, e.at::text as at, e.from_status as "fromStatus", e.to_status as "toStatus", l.name as "locationName",
           d.id::int as "documentId", d.doc_no as "docNo", d.type as "docType", trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) as "userName", e.note
      from product_serial_events e
      left join locations l on l.id = e.location_id
      left join documents d on d.id = e.document_id
      left join users u on u.id = e.user_id
     where e.business_id = ${bid} and e.serial_id = ${serialId}
     order by e.at desc, e.id desc limit 200`) as unknown as Promise<SerialEvent[]>;
}

/** IMEI / serials list filters (URL: q · status · loc · product). `q` is a partial match on IMEI 1 / IMEI 2. */
export type SerialListFilter = { q?: string; status?: string; locationId?: number | null; productId?: number | null };
export const SERIAL_PAGE_SIZE = 50;
export type SerialListRow = {
  id: number; serialNumber: string; serial2: string | null; status: SerialStatus; productId: number; productName: string; variationId: number; variationName: string;
  locationId: number | null; locationName: string | null; warrantyUntil: string | null; receivedAt: string | null; soldAt: string | null; customerName: string | null; saleDocNo: string | null;
};
/** Whatever came from the URL / the browser, made safe. */
export function cleanSerialFilter(f: SerialListFilter): SerialListFilter {
  const status = typeof f.status === "string" && (SERIAL_STATUSES as readonly string[]).includes(f.status) ? f.status : undefined;
  const n = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return { q: typeof f.q === "string" ? f.q.slice(0, 40) : "", status, locationId: n(f.locationId), productId: n(f.productId) };
}

/**
 * Every serial of the business, newest received first, filtered (docs/25 M0 polish; Quikpair ProductSerialController
 * index): status, shop, product and a partial IMEI search (`ilike`). Units at shops the user can't see are left out
 * (sold ones keep the shop they left from). Void (cancelled receipts) only when asked for by status.
 */
export async function serialList(session: Session, f: SerialListFilter, page = 1, pageSize = SERIAL_PAGE_SIZE): Promise<{ rows: SerialListRow[]; total: number; page: number; pageSize: number }> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const q = normaliseSerial(f.q ?? "");
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const conds = [sql`ps.business_id = ${bid}`];
  conds.push(f.status ? sql`ps.status = ${f.status}` : sql`ps.status <> 'void'`);
  if (q) conds.push(sql`(ps.serial_number ilike ${like} or ps.serial_2 ilike ${like})`);
  if (f.locationId) conds.push(sql`ps.location_id = ${f.locationId}`);
  if (f.productId) conds.push(sql`ps.product_id = ${f.productId}`);
  if (!can(session, "location.access_all")) conds.push(sql`(ps.location_id is null or ps.location_id in ${session.locationIds.length ? session.locationIds : [0]})`);
  const where = sql.join(conds, sql` and `);
  const [rows, [cnt]] = await Promise.all([
    db.execute<SerialListRow>(sql`
      select ps.id::int as id, ps.serial_number as "serialNumber", ps.serial_2 as "serial2", ps.status, ps.product_id::int as "productId", p.name as "productName",
             ps.variation_id::int as "variationId", v.name as "variationName", ps.location_id::int as "locationId", l.name as "locationName",
             ps.warranty_until::text as "warrantyUntil", ps.received_at::text as "receivedAt", ps.sold_at::text as "soldAt",
             case when ps.status = 'sold' then c.display_name end as "customerName", case when ps.status = 'sold' then d.doc_no end as "saleDocNo"
        from product_serials ps join products p on p.id = ps.product_id join variations v on v.id = ps.variation_id left join locations l on l.id = ps.location_id
        left join document_lines dl on dl.id = ps.sale_line_id left join documents d on d.id = dl.document_id left join contacts c on c.id = d.contact_id
       where ${where}
       order by ps.received_at desc nulls last, ps.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`),
    db.execute<{ n: number }>(sql`select count(*)::int as n from product_serials ps where ${where}`),
  ]);
  return { rows, total: Number(cnt?.n ?? 0), page, pageSize };
}

/** Units of one product (the product page's Serials section): the list above for one product, in-stock ones first. */
export async function productSerialList(session: Session, productId: number, f: Omit<SerialListFilter, "productId"> = {}) {
  const r = await serialList(session, { ...f, productId }, 1, 500);
  return r.rows.sort((a, b) => Number(b.status === "in_stock") - Number(a.status === "in_stock"));
}

/** Per status counts of one product's units (the product page's Serials section header). */
export async function productSerialCounts(session: Session, productId: number): Promise<Record<string, number>> {
  assertServerSession(session);
  const db = await getDb();
  const rows = await db.execute<{ status: string; n: number }>(sql`select status, count(*)::int as n from product_serials where business_id = ${session.business!.id} and product_id = ${productId} and status <> 'void' group by status`);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** One unit offered by the "Which unit?" picker (POS / sale form). `price` / `label`: a used phone's asking price and line label. */
export type UnitChoice = { serialNumber: string; serial2: string | null; receivedAt: string | null; price?: number; label?: string };

/**
 * The in-stock units of an item at one shop that may be sold (docs/25 M0 polish, the "Which unit?" picker): searched by
 * part of IMEI 1 / IMEI 2, oldest first (FIFO). A used phone that is not listed for sale is left out. A variant that
 * sells from its main item's stock shows the main item's units.
 */
export async function unitsForSale(session: Session, o: { variationId: number; locationId: number; q?: string; limit?: number; /** adjust: a write-off may also take a held / damaged / lost unit (stock.ts layersForSerials) */ purpose?: "sale" | "adjust" | "transfer" }): Promise<UnitChoice[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const target = (await stockTargetsFor(db as unknown as Tx, bid, [o.variationId])).get(o.variationId);
  if (!target || !target.own || !target.factor.eq(1)) return [];
  const q = normaliseSerial(o.q ?? "");
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const usedOn = !!session.business!.enabledModules?.used_devices && (o.purpose ?? "sale") === "sale";
  const statuses = o.purpose === "adjust" ? ["in_stock", "held", "damaged", "lost", "under_maintenance"] : ["in_stock"];
  const rows = await db.execute<{ serialNumber: string; serial2: string | null; receivedAt: string | null; status: string; used: boolean; listed: boolean | null; asking: string | null; grade: string | null; model: string | null; storage: string | null; margin: boolean }>(sql`
    select ps.serial_number as "serialNumber", ps.serial_2 as "serial2", ps.received_at::text as "receivedAt", ps.status,
           (u.serial_id is not null) as used, u.listed, u.asking_price::text as asking, u.grade, u.model, u.storage, ps.margin_scheme as margin
      from product_serials ps left join used_device_details u on u.serial_id = ps.id and u.business_id = ${bid}
     where ps.business_id = ${bid} and ps.variation_id = ${target.variationId} and ps.location_id = ${o.locationId} and ps.status in ${statuses} and ps.layer_id is not null
       ${q ? sql`and (ps.serial_number ilike ${like} or ps.serial_2 ilike ${like})` : sql``}
       ${usedOn ? sql`and (u.serial_id is null or u.listed)` : sql``}
     order by ps.received_at nulls last, ps.id limit ${Math.min(Math.max(o.limit ?? 50, 1), 200)}`);
  return rows.map((r) => (r.used && usedOn
    ? { serialNumber: r.serialNumber, serial2: r.serial2, receivedAt: r.receivedAt, price: r.asking != null ? Number(r.asking) : undefined, label: [`Used${r.grade ? ` · Grade ${r.grade}` : ""}`, [r.model, r.storage].filter(Boolean).join(" "), r.margin ? "margin scheme" : ""].filter(Boolean).join(" · ") }
    : { serialNumber: r.serialNumber, serial2: r.serial2, receivedAt: r.receivedAt, ...(r.status !== "in_stock" ? { label: r.status.replace(/_/g, " ") } : {}) }));
}

/**
 * Return screens (docs/25 M0 polish): the units a return may name, per original line.
 * - `sale`: the serials sold on each invoice line and not yet back (status `sold`, `sale_line_id` = the line);
 * - `purchase`: the serials received on each purchase line and still in stock (`purchase_line_id` = the line).
 */
export async function returnableUnits(session: Session, kind: "sale" | "purchase", lineIds: number[]): Promise<Record<number, string[]>> {
  assertServerSession(session);
  if (!lineIds.length) return {};
  const db = await getDb(); const bid = session.business!.id;
  const rows = kind === "sale"
    ? await db.execute<{ line: number; n: string }>(sql`select sale_line_id::int as line, serial_number as n from product_serials where business_id = ${bid} and status = 'sold' and sale_line_id in ${lineIds} order by serial_number`)
    : await db.execute<{ line: number; n: string }>(sql`select purchase_line_id::int as line, serial_number as n from product_serials where business_id = ${bid} and status = 'in_stock' and purchase_line_id in ${lineIds} order by serial_number`);
  const out: Record<number, string[]> = {};
  for (const r of rows) (out[Number(r.line)] ??= []).push(r.n);
  return out;
}
