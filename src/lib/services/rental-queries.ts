import "server-only";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { coverLabel } from "./rental-pricing";
import { bulkFree, freeUnits, heldFor, overlapping } from "./rental-availability";
import { TIER_HOURS, addonsOf, buildBill, linesOf, moneyOf, previewTotals, rentalSettings, totalsOf } from "./rental";
import type { Tx } from "./stock";
import { inMyLocations, myLocationsSql } from "@/lib/auth/locations";

/** Read side of Rental (modules/rental.md): list with tabs, one rental, rentable items, calendar, settings. */

export const RENTAL_TABS = ["today", "out", "overdue", "upcoming", "quotes", "settle", "closed", "cancelled", "all"] as const;
export type RentalTab = (typeof RENTAL_TABS)[number];
export const TAB_LABEL: Record<RentalTab, string> = { today: "Today", out: "Out", overdue: "Overdue", upcoming: "Upcoming", quotes: "Quotes", settle: "To settle", closed: "Closed", cancelled: "Cancelled", all: "All" };

function tabWhere(tab: RentalTab, tz: string): SQL {
  const today = sql`(now() at time zone ${tz})::date`;
  switch (tab) {
    case "today": return sql`((r.status = 'confirmed' and (r.start_at at time zone ${tz})::date <= ${today}) or (r.status = 'out' and exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and (b.end_at at time zone ${tz})::date = ${today})))`;
    case "out": return sql`r.status = 'out'`;
    case "overdue": return sql`r.status = 'out' and exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now())`;
    case "upcoming": return sql`r.status = 'confirmed'`;
    case "quotes": return sql`r.status = 'draft'`;
    case "settle": return sql`r.status = 'returned'`;
    case "closed": return sql`r.status = 'closed'`;
    case "cancelled": return sql`r.status = 'cancelled'`;
    default: return sql`true`;
  }
}

function scope(session: Session, q?: string): SQL {
  const bid = session.business!.id;
  const own = can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`;
  const term = q?.trim() ? `%${q.trim()}%` : null;
  const search = term ? sql`and (r.rent_no ilike ${term} or c.display_name ilike ${term} or c.mobile ilike ${term}
    or exists (select 1 from rental_lines rl join product_serials ps on ps.id = rl.serial_id where rl.rental_id = r.id and (ps.serial_number ilike ${term} or ps.serial_2 ilike ${term})))` : sql``;
  return sql`r.business_id = ${bid} ${own} and ${myLocationsSql(session, "r.location_id")} ${search}`;
}

/**
 * The rentals list's filter bar (all in the URL): the booking window overlapping [from, to] (shop dates, inclusive),
 * customer (name / mobile, or a contact id), fleet location, delivery yes / no, only with money due, and an amount range.
 */
export type RentalFilters = { from?: string; to?: string; customer?: string; loc?: number | null; delivery?: "yes" | "no" | ""; due?: boolean; min?: number | null; max?: number | null };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const TOTAL_SQL = sql`coalesce(d.grand_total, (select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl where rl.rental_id = r.id), 0)`;
/** What is still to pay on a rental: the final bill's due, plus the dues of its interim bills. */
const DUE_SQL = sql`(case when d.status = 'final' then greatest(d.grand_total - d.paid_total, 0) else 0 end
  + coalesce((select sum(greatest(x.grand_total - x.paid_total, 0)) from rental_interim_bills ib join documents x on x.id = ib.document_id where ib.rental_id = r.id and x.status = 'final'), 0))`;
export function filterWhere(f: RentalFilters, tz: string): SQL {
  const parts: SQL[] = [];
  if (f.from && ISO_DAY.test(f.from)) parts.push(sql`r.end_at >= (${f.from}::date::timestamp at time zone ${tz})`);
  if (f.to && ISO_DAY.test(f.to)) parts.push(sql`r.start_at < ((${f.to}::date + 1)::timestamp at time zone ${tz})`);
  const cust = f.customer?.trim();
  if (cust) parts.push(/^\d{1,9}$/.test(cust) ? sql`(r.contact_id = ${Number(cust)} or c.mobile ilike ${`%${cust}%`})` : sql`(c.display_name ilike ${`%${cust}%`} or c.mobile ilike ${`%${cust}%`})`);
  if (f.loc) parts.push(sql`r.location_id = ${f.loc}`);
  if (f.delivery === "yes") parts.push(sql`coalesce((r.delivery ->> 'required')::boolean, false)`);
  if (f.delivery === "no") parts.push(sql`not coalesce((r.delivery ->> 'required')::boolean, false)`);
  if (f.due) parts.push(sql`${DUE_SQL} > 0.005`);
  if (f.min != null && Number.isFinite(f.min)) parts.push(sql`${TOTAL_SQL} >= ${f.min}`);
  if (f.max != null && Number.isFinite(f.max)) parts.push(sql`${TOTAL_SQL} <= ${f.max}`);
  return parts.length ? sql`and ${sql.join(parts, sql` and `)}` : sql``;
}
export const hasFilters = (f: RentalFilters) => !!(f.from || f.to || f.customer?.trim() || f.loc || f.delivery || f.due || f.min != null || f.max != null);

export type RentalRow = { id: number; rentNo: string; status: string; customer: string; mobile: string | null; startAt: string; endAt: string; items: number; out: number; back: number; overdue: boolean; total: string; due: string | null; delivery: boolean; token: string; altMobile: string | null };

type ListQuery = { tab?: string; q?: string; page?: number; pageSize?: number; filters?: RentalFilters };
export async function listRentals(session: Session, q: ListQuery) {
  assertServerSession(session);
  return listRentalsTx(await getDb(), session, q);
}
export async function listRentalsTx(db: Tx, session: Session, q: ListQuery) {
  const tab = (RENTAL_TABS as readonly string[]).includes(q.tab ?? "") ? (q.tab as RentalTab) : "today";
  const page = Math.max(1, q.page ?? 1), size = Math.min(100, q.pageSize ?? 30);
  const where = sql`${scope(session, q.q)} and ${tabWhere(tab, session.business!.timeZone)} ${filterWhere(q.filters ?? {}, session.business!.timeZone)}`;
  const order = tab === "quotes" || tab === "closed" || tab === "cancelled" || tab === "all" ? sql`r.id desc` : tab === "upcoming" ? sql`r.start_at, r.id` : sql`r.end_at, r.id`;
  const rows = await db.execute<RentalRow>(sql`
    select r.id::int, r.rent_no as "rentNo", r.status, c.display_name as customer, c.mobile, r.start_at::text as "startAt", r.end_at::text as "endAt",
           (select count(*)::int from rental_lines rl where rl.rental_id = r.id) as items,
           (select count(*)::int from rental_bookings b where b.rental_id = r.id and b.status = 'out') as out,
           (select count(*)::int from rental_bookings b where b.rental_id = r.id and b.status = 'returned') as back,
           exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now()) as overdue,
           coalesce(d.grand_total, (select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl where rl.rental_id = r.id), 0)::text as total,
           case when d.status = 'final' or ${DUE_SQL} > 0 then ${DUE_SQL}::text end as due,
           coalesce((r.delivery ->> 'required')::boolean, false) as delivery, r.public_token as token, c.alternate_number as "altMobile"
      from rental_orders r join contacts c on c.id = r.contact_id left join documents d on d.id = r.sale_document_id
     where ${where} order by ${order} limit ${size} offset ${(page - 1) * size}`);
  const [t] = await db.execute<{ n: number }>(sql`select count(*)::int n from rental_orders r join contacts c on c.id = r.contact_id left join documents d on d.id = r.sale_document_id where ${where}`);
  return { rows: [...rows], total: Number(t?.n ?? 0), page, pageSize: size };
}

/** What each tab lists, under the list's filters and search. */
export async function rentalCounts(session: Session, filters: RentalFilters = {}, q?: string) {
  assertServerSession(session);
  const db = await getDb(); const tz = session.business!.timeZone;
  const parts = RENTAL_TABS.filter((t) => t !== "all").map((t) => sql`count(*) filter (where ${tabWhere(t, tz)})::int as ${sql.identifier(t)}`);
  const [r] = await db.execute<Record<string, number>>(sql`select ${sql.join(parts, sql`, `)} from rental_orders r join contacts c on c.id = r.contact_id left join documents d on d.id = r.sale_document_id where ${scope(session, q)} ${filterWhere(filters, tz)}`);
  return r ?? {};
}

export async function getRental(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [r] = await db.select().from(s.rentalOrders).where(and(eq(s.rentalOrders.id, id), eq(s.rentalOrders.businessId, bid)));
  if (!r || (!can(session, "rental.view_all") && r.createdBy !== session.user.id) || !inMyLocations(session, r.locationId)) return null;
  const [contact] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber, email: s.contacts.email }).from(s.contacts).where(eq(s.contacts.id, r.contactId));
  const [location] = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(eq(s.locations.id, r.locationId));
  const lines = await db.execute<{ id: number; product_id: number; name: string; sku: string | null; qty: string; serial_id: number | null; serial: string | null; start_at: string; end_at: string; breakdown: s.RentalBreakdown; rent: string; insurance: boolean; insurance_amount: string; price_override: string | null; override_reason: string | null; deposit: string; billed_rent: string; late_fee: string; damage: string; tracking: string | null; deposit_default: string | null; pricing_mode: string; insurance_terms: string | null; has_insurance: boolean; tax_name: string | null; tax_rate: string | null; tax_inclusive: boolean }>(sql`
    select rl.id::int, rl.product_id::int, p.name, p.sku, rl.qty::text, rl.serial_id::int, ps.serial_number as serial, rl.start_at::text, rl.end_at::text, rl.pricing_breakdown as breakdown,
           rl.rent_amount::text as rent, rl.insurance, rl.insurance_amount::text, rl.price_override::text, rl.override_reason, rl.deposit_amount::text as deposit,
           rl.billed_rent::text, rl.late_fee::text, rl.damage_charge::text as damage, p.rental_tracking as tracking, p.rental_deposit::text as deposit_default,
           rl.pricing_mode, rl.insurance_terms, tc.name as tax_name, tc.nominal_rate::text as tax_rate, p.rent_tax_inclusive as tax_inclusive,
           exists (select 1 from rental_rates rr where rr.product_id = rl.product_id and rr.is_active and rr.insurance_price is not null) as has_insurance
      from rental_lines rl join products p on p.id = rl.product_id left join product_serials ps on ps.id = rl.serial_id
      left join tax_categories tc on tc.id = coalesce(p.rent_tax_category_id, p.tax_category_id)
     where rl.rental_id = ${r.id} order by rl.id`);
  const bookings = await db.execute<{ id: number; line_id: number; product_id: number; name: string; serial: string | null; qty: string; start_at: string; end_at: string; status: string; handed_over_at: string | null; returned_at: string | null; return_condition: string | null; late_fee: string }>(sql`
    select b.id::int, b.rental_line_id::int as line_id, b.product_id::int, p.name, ps.serial_number as serial, b.qty::text, b.start_at::text, b.end_at::text, b.status,
           b.handed_over_at::text, b.returned_at::text, b.return_condition, b.late_fee::text
      from rental_bookings b join products p on p.id = b.product_id left join product_serials ps on ps.id = b.serial_id
     where b.rental_id = ${r.id} order by b.id`);
  const events = await db.execute<{ id: number; event: string; note: string | null; amount: string | null; at: string; user: string | null }>(sql`
    select e.id::int, e.event, e.note, e.amount::text, e.at::text, nullif(trim(concat(u.first_name, ' ', coalesce(u.last_name, ''))), '') as user
      from rental_events e left join users u on u.id = e.user_id where e.rental_id = ${r.id} order by e.at desc, e.id desc`);
  const money = await moneyOf(db, bid, r);
  const addons = await addonsOf(db, r.id);
  const interim = await db.execute<{ id: number; document_id: number; doc_no: string | null; period_start: string; period_end: string; amount: string; total: string; paid: string }>(sql`
    select ib.id::int, ib.document_id::int, d.doc_no, ib.period_start::text, ib.period_end::text, ib.amount::text, d.grand_total::text total, d.paid_total::text paid
      from rental_interim_bills ib join documents d on d.id = ib.document_id where ib.rental_id = ${r.id} order by ib.id`);
  const rawLines = await linesOf(db, r.id);
  const t = totalsOf(r, rawLines, addons);
  // the whole rental as one bill, tax included (rates may be set with or without tax) — the agreement and the quote show it
  const fullLines = rawLines.map((l) => ({ ...l, billedRent: "0", billedInsurance: "0" }));
  const full = await previewTotals(db, bid, r, await buildBill(db, bid, r, fullLines, addons, 0));
  const total = money.bill && money.bill.status !== "cancelled" ? money.bill.total : full.total;
  const interimDue = interim.reduce((a, x) => a.plus(Decimal.max(new Decimal(x.total).minus(x.paid), 0)), new Decimal(0));
  const overdue = bookings.some((b) => b.status === "out" && new Date(b.end_at) < new Date());
  const now = Date.now();
  const canBillSoFar = r.status === "out" && now - (r.billedUntil ?? r.startAt).getTime() > 86400000 && r.endAt.getTime() > now;
  const settings = rentalSettings(session.business!.settings);
  // monthly-rate rental still out: when the rental_daily job raises its next automatic bill (rental-extras autoMonthlyBillsTx)
  const M = TIER_HOURS.month! * 3600000;
  const monthly = settings.autoMonthlyBill && ["confirmed", "out"].includes(r.status) && rawLines.some((l) => (l.pricingBreakdown ?? []).some((p) => p.tier === "month"));
  const nextAt = monthly ? new Date(r.startAt.getTime() + (Math.floor(((r.billedUntil ?? r.startAt).getTime() - r.startAt.getTime()) / M) + 1) * M) : null;
  const nextMonthlyBill = nextAt && nextAt < r.endAt ? nextAt.toISOString() : null;
  return {
    ...r, contact, location, overdue, canBillSoFar, nextMonthlyBill, settings,
    lines: lines.map((l) => ({ ...l, label: coverLabel(l.breakdown ?? []) })), bookings: [...bookings], events: [...events],
    addons: addons.map((a) => ({ id: a.id, name: a.name, pricing: a.pricing, productId: a.productId, unitPrice: a.unitPrice, qty: a.qty, amount: a.amount, qtyReturned: a.qtyReturned, returnCondition: a.returnCondition, charge: a.charge })),
    interim: [...interim],
    money: { ...money, total, discount: t.discount, fullTotal: full.total, tax: full.tax, preTax: totalsOf(r, fullLines, addons).total, addons: t.addons, interimBilled: interim.reduce((a, x) => a.plus(x.amount), new Decimal(0)).toFixed(2), interimDue: interimDue.toFixed(2) },
  };
}
export type RentalView = NonNullable<Awaited<ReturnType<typeof getRental>>>;

/** Fleet locations this user may rent from, and the money options a hand-over / settle needs. */
export async function rentalOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const locs = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), eq(s.locations.isRentalFleet, true), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  const fleets = can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  const { paymentOptions } = await import("./purchase-options");
  const pay = await paymentOptions(session);
  return { fleets, methods: pay.methods.filter((m) => m.kind !== "credit"), accounts: pay.accounts, sym: session.business!.currencySymbol, settings: rentalSettings(session.business!.settings) };
}

export type RentableItem = { id: number; name: string; sku: string | null; tracking: "unit" | "bulk"; deposit: string; rates: Array<{ tier: string; hours: number; price: string; insurancePrice: string | null }>; total: string; free: string; units: Array<{ id: number; serial: string; free: boolean }> };

/** Rentable products matching a search, with free / total for the dates at the fleet location and their free units. */
export async function searchRentableTx(db: Tx, session: Session, q: { q?: string; locationId: number; start: Date; end: Date; excludeRentalId?: number | null; limit?: number; ids?: number[] }): Promise<RentableItem[]> {
  const bid = session.business!.id;
  const term = q.q?.trim() ? `%${q.q.trim()}%` : null;
  const prods = await db.execute<{ id: number; name: string; sku: string | null; tracking: string | null; deposit: string | null }>(sql`
    select p.id::int, p.name, p.sku, p.rental_tracking as tracking, p.rental_deposit::text as deposit from products p
     where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null ${term ? sql`and (p.name ilike ${term} or p.sku ilike ${term} or exists (select 1 from variations v where v.product_id = p.id and v.deleted_at is null and v.barcode = ${q.q!.trim()}))` : sql``}
       ${q.ids ? sql`and p.id in ${q.ids.length ? q.ids : [-1]}` : sql``}
     order by p.name limit ${q.limit ?? 20}`);
  if (!prods.length) return [];
  const ids = prods.map((p) => Number(p.id));
  const rates = await db.select({ productId: s.rentalRates.productId, tier: s.rentalRates.tier, hours: s.rentalRates.hours, price: s.rentalRates.price, insurancePrice: s.rentalRates.insurancePrice }).from(s.rentalRates)
    .where(and(eq(s.rentalRates.businessId, bid), sql`${s.rentalRates.productId} in ${ids}`, eq(s.rentalRates.isActive, true))).orderBy(s.rentalRates.hours);
  const units = await freeUnits(db, { businessId: bid, productIds: ids, locationId: q.locationId, start: q.start, end: q.end, excludeRentalId: q.excludeRentalId });
  const out: RentableItem[] = [];
  for (const p of prods) {
    const tracking = p.tracking === "unit" ? "unit" : "bulk";
    const mine = units.filter((u) => Number(u.product_id) === Number(p.id));
    let total = new Decimal(0), free = new Decimal(0);
    if (tracking === "unit") { total = new Decimal(mine.length); free = new Decimal(mine.filter((u) => u.free).length); }
    else { const f = await bulkFree(db, { businessId: bid, productId: Number(p.id), locationId: q.locationId, start: q.start, end: q.end, excludeRentalId: q.excludeRentalId }); total = f.total; free = f.free; }
    out.push({
      id: Number(p.id), name: p.name, sku: p.sku, tracking, deposit: p.deposit ?? "0",
      rates: rates.filter((r) => r.productId === Number(p.id)).map((r) => ({ tier: r.tier, hours: r.hours, price: r.price, insurancePrice: r.insurancePrice })),
      total: total.toString(), free: free.toString(), units: mine.map((u) => ({ id: Number(u.id), serial: u.serial_number, free: u.free })),
    });
  }
  return out;
}

export type RateItem = {
  id: number; name: string; sku: string | null; serialised: boolean; isRentable: boolean; tracking: "unit" | "bulk"; deposit: string | null;
  rates: Record<string, { price: string; insurancePrice: string | null }>;
  /** custom tiers, each with its own length */
  custom: Array<{ hours: number; price: string; insurancePrice: string | null }>;
  taxCategoryId: number | null; rentTaxCategoryId: number | null; rentTaxInclusive: boolean; insuranceTerms: string | null;
  units: number; damaged: Array<{ id: number; serial: string; status: string }>;
};

/**
 * Products for the Rental items & rates screen, a page at a time (rentalItemsPage scrolls the rest in): rentable ones
 * first, then the rest matching the search. `total` counts every match.
 */
export async function rentalItems(session: Session, q: { q?: string; all?: boolean; page?: number; pageSize?: number }): Promise<{ rows: RateItem[]; total: number }> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const term = q.q?.trim() ? `%${q.q.trim()}%` : null;
  const size = Math.min(Math.max(Math.floor(q.pageSize ?? 30) || 30, 1), 100), page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const match = sql`p.business_id = ${bid} and p.deleted_at is null and coalesce(p.sku, '') not like 'SVC-%' and coalesce(p.sku, '') not like 'CUSTOM-%'
       ${term ? sql`and (p.name ilike ${term} or p.sku ilike ${term})` : q.all ? sql`` : sql`and p.is_rentable`}`;
  const counted = db.execute<{ n: number }>(sql`select count(*)::int as n from products p where ${match}`);
  const rows = await db.execute<{ id: number; name: string; sku: string | null; serialised: boolean; is_rentable: boolean; tracking: string | null; deposit: string | null; units: number; tax_category_id: number | null; rent_tax_category_id: number | null; rent_tax_inclusive: boolean; insurance_terms: string | null }>(sql`
    select p.id::int, p.name, p.sku, p.enable_serial_numbers as serialised, p.is_rentable, p.rental_tracking as tracking, p.rental_deposit::text as deposit,
           p.tax_category_id::int, p.rent_tax_category_id::int, p.rent_tax_inclusive, p.rental_insurance_terms as insurance_terms,
           (select count(*)::int from product_serials ps join locations l on l.id = ps.location_id where ps.product_id = p.id and l.is_rental_fleet and ps.status in ('in_stock', 'rented')) as units
      from products p
     where ${match}
     order by p.is_rentable desc, p.name, p.id limit ${size} offset ${(page - 1) * size}`);
  const total = Number((await counted)[0]?.n ?? 0);
  if (!rows.length) return { rows: [], total };
  const ids = rows.map((r) => Number(r.id));
  const rates = await db.select().from(s.rentalRates).where(and(eq(s.rentalRates.businessId, bid), sql`${s.rentalRates.productId} in ${ids}`));
  const damaged = await db.execute<{ id: number; product_id: number; serial_number: string; status: string }>(sql`
    select ps.id::int, ps.product_id::int, ps.serial_number, ps.status from product_serials ps join locations l on l.id = ps.location_id
     where ps.business_id = ${bid} and ps.product_id in ${ids} and l.is_rental_fleet and ps.status in ('damaged', 'under_maintenance') order by ps.serial_number`);
  return { total, rows: rows.map((r) => ({
    id: Number(r.id), name: r.name, sku: r.sku, serialised: r.serialised, isRentable: r.is_rentable, tracking: r.tracking === "unit" ? "unit" : "bulk", deposit: r.deposit, units: Number(r.units),
    rates: Object.fromEntries(rates.filter((x) => x.productId === Number(r.id) && x.tier !== "custom").map((x) => [x.tier, { price: x.price, insurancePrice: x.insurancePrice }])),
    custom: rates.filter((x) => x.productId === Number(r.id) && x.tier === "custom").sort((a, b) => a.hours - b.hours).map((x) => ({ hours: x.hours, price: x.price, insurancePrice: x.insurancePrice })),
    taxCategoryId: r.tax_category_id == null ? null : Number(r.tax_category_id), rentTaxCategoryId: r.rent_tax_category_id == null ? null : Number(r.rent_tax_category_id),
    rentTaxInclusive: r.rent_tax_inclusive !== false, insuranceTerms: r.insurance_terms,
    damaged: damaged.filter((d) => Number(d.product_id) === Number(r.id)).map((d) => ({ id: Number(d.id), serial: d.serial_number, status: d.status })),
  })) };
}

export type CalendarRow = { key: string; label: string; sub: string; bulkTotal: number | null; productId: number; serialId: number | null; bookable: boolean; cells: Array<{ booked: number; overdue: boolean; hold?: boolean; delivery?: boolean; pickup?: boolean; rentals: Array<{ id: number; rentNo: string }> }> };

/** Units (unit-tracked) and products (bulk) as rows, `days` days from `from` as columns; booked cells and overdue ones. */
export async function calendar(session: Session, q: { locationId: number; from: Date; days: number }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const end = new Date(q.from.getTime() + q.days * 86400000);
  const units = await db.execute<{ id: number; product_id: number; name: string; serial_number: string; status: string }>(sql`
    select ps.id::int, ps.product_id::int, p.name, ps.serial_number, ps.status from product_serials ps join products p on p.id = ps.product_id
     where ps.business_id = ${bid} and p.is_rentable and p.rental_tracking = 'unit' and ps.location_id = ${q.locationId} and ps.status in ('in_stock', 'rented', 'damaged', 'under_maintenance')
     order by p.name, ps.serial_number`);
  const bulk = await db.execute<{ id: number; name: string; total: string }>(sql`
    select p.id::int, p.name, coalesce((select sum(sl.qty_on_hand) from stock_levels sl where sl.product_id = p.id and sl.location_id = ${q.locationId}), 0)::text as total
      from products p where p.business_id = ${bid} and p.is_rentable and coalesce(p.rental_tracking, 'bulk') = 'bulk' and p.deleted_at is null order by p.name`);
  const bookings = await db.execute<{ serial_id: number | null; product_id: number; qty: string; start_at: string; end_at: string; booked_end: string; overdue: boolean; rental_id: number; rent_no: string; delivery_at: string | null; pickup_at: string | null }>(sql`
    select b.serial_id::int, b.product_id::int, b.qty::text, b.start_at::text, (case when b.status = 'out' then greatest(b.end_at, now()) else b.end_at end)::text as end_at,
           b.end_at::text as booked_end, (b.status = 'out' and b.end_at < now()) as overdue, r.id::int as rental_id, r.rent_no,
           case when (r.delivery ->> 'required')::boolean then r.delivery ->> 'at' end as delivery_at,
           case when (r.delivery ->> 'required')::boolean then r.delivery ->> 'pickupAt' end as pickup_at
      from rental_bookings b join rental_orders r on r.id = b.rental_id
     where b.business_id = ${bid} and r.location_id = ${q.locationId} and b.status in ('held', 'out')
       and b.start_at < ${end.toISOString()}::timestamptz and (case when b.status = 'out' then greatest(b.end_at, now()) else b.end_at end) > ${q.from.toISOString()}::timestamptz`);
  const holds = await db.execute<{ serial_id: number; start_at: string; end_at: string | null }>(sql`
    select h.serial_id::int, h.start_at::text, h.end_at::text from serial_holds h
     where h.business_id = ${bid} and h.released_at is null and h.start_at < ${end.toISOString()}::timestamptz and coalesce(h.end_at, 'infinity'::timestamptz) > ${q.from.toISOString()}::timestamptz`);
  const holdCells = (serialId: number) => Array.from({ length: q.days }, (_, i) => {
    const a = q.from.getTime() + i * 86400000, z = a + 86400000;
    return holds.some((h) => Number(h.serial_id) === serialId && new Date(h.start_at).getTime() < z && (!h.end_at || new Date(h.end_at).getTime() > a));
  });
  const cellsFor = (match: (b: (typeof bookings)[number]) => boolean) => Array.from({ length: q.days }, (_, i) => {
    const a = q.from.getTime() + i * 86400000, z = a + 86400000;
    const hit = bookings.filter((b) => match(b) && new Date(b.start_at).getTime() < z && new Date(b.end_at).getTime() > a);
    const seen = new Map<number, string>(); hit.forEach((b) => seen.set(Number(b.rental_id), b.rent_no));
    // overdue: the part of an out booking after its booked end (it stretches to now)
    const inDay = (v: string | null) => !!v && new Date(v).getTime() >= a && new Date(v).getTime() < z;
    return { booked: hit.reduce((x, b) => x + Number(b.qty), 0), overdue: hit.some((b) => b.overdue && z > new Date(b.booked_end).getTime()), rentals: [...seen].map(([id, rentNo]) => ({ id, rentNo })),
      delivery: hit.some((b) => inDay(b.delivery_at)), pickup: hit.some((b) => inDay(b.pickup_at)) };
  });
  const rows: CalendarRow[] = [
    ...units.map((u) => { const hc = holdCells(Number(u.id)); return { key: `u${u.id}`, productId: Number(u.product_id), serialId: Number(u.id), bookable: u.status === "in_stock" || u.status === "rented", label: u.name, sub: u.serial_number + (u.status === "damaged" || u.status === "under_maintenance" ? ` · ${u.status.replace(/_/g, " ")}` : ""), bulkTotal: null, cells: cellsFor((b) => Number(b.serial_id) === Number(u.id)).map((c, i) => ({ ...c, hold: hc[i]! })) }; }),
    ...bulk.map((p) => ({ key: `p${p.id}`, productId: Number(p.id), serialId: null, bookable: true, label: p.name, sub: `${Number(p.total)} in fleet`, bulkTotal: Number(p.total), cells: cellsFor((b) => b.serial_id == null && Number(b.product_id) === Number(p.id)) })),
  ];
  return rows;
}

/** Settings › Rental: the stored settings and every location with its fleet tick. */
export async function rentalSettingsView(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const locations = await db.select({ id: s.locations.id, name: s.locations.name, fleet: s.locations.isRentalFleet }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  return { settings: rentalSettings(session.business!.settings), locations };
}

/** Add-ons for the Add-ons screen and the rental page's picker. */
export async function rentalAddonList(session: Session, opts: { activeOnly?: boolean } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<{ id: number; product_id: number | null; product: string | null; name: string; description: string | null; pricing: string; flat_price: string | null; tier_prices: Record<string, number> | null; sort_order: number; is_active: boolean }>(sql`
    select a.id::int, a.product_id::int, p.name product, a.name, a.description, a.pricing, a.flat_price::text, a.tier_prices, a.sort_order, a.is_active
      from rental_addons a left join products p on p.id = a.product_id
     where a.business_id = ${bid} ${opts.activeOnly ? sql`and a.is_active` : sql``} order by a.sort_order, a.name`);
  return rows.map((r) => ({ id: Number(r.id), productId: r.product_id == null ? null : Number(r.product_id), product: r.product, name: r.name, description: r.description, pricing: r.pricing, flatPrice: r.flat_price, tierPrices: r.tier_prices ?? {}, sortOrder: r.sort_order, isActive: r.is_active }));
}
export type AddonRow = Awaited<ReturnType<typeof rentalAddonList>>[number];

/** Fleet units (unit-tracked rentable items) with their open holds — the Maintenance holds screen. */
export async function holdsView(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const units = await db.execute<{ id: number; name: string; serial_number: string; status: string; location: string }>(sql`
    select ps.id::int, p.name, ps.serial_number, ps.status, l.name location from product_serials ps join products p on p.id = ps.product_id join locations l on l.id = ps.location_id
     where ps.business_id = ${bid} and p.is_rentable and p.rental_tracking = 'unit' and l.is_rental_fleet and ps.status in ('in_stock', 'rented', 'damaged', 'under_maintenance')
     order by p.name, ps.serial_number`);
  const holds = await db.execute<{ id: number; serial_id: number; name: string; serial_number: string; start_at: string; end_at: string | null; reason: string | null; created_at: string; current: boolean }>(sql`
    select h.id::int, h.serial_id::int, p.name, ps.serial_number, h.start_at::text, h.end_at::text, h.reason, h.created_at::text,
           (h.start_at <= now() and coalesce(h.end_at, 'infinity'::timestamptz) > now()) as current
      from serial_holds h join product_serials ps on ps.id = h.serial_id join products p on p.id = ps.product_id
     where h.business_id = ${bid} and h.released_at is null order by h.start_at`);
  return { units: units.map((u) => ({ id: Number(u.id), name: u.name, serial: u.serial_number, status: u.status, location: u.location })), holds: holds.map((h) => ({ id: Number(h.id), serialId: Number(h.serial_id), name: h.name, serial: h.serial_number, startAt: h.start_at, endAt: h.end_at, reason: h.reason, current: h.current })) };
}

// ───────────────────────────── availability board ─────────────────────────────
export type AvailUnit = { id: number; serial: string; status: string; state: "free" | "booked" | "hold"; rentals: Array<{ id: number; rentNo: string }>; holdReason: string | null };
export type AvailRow = { productId: number; name: string; sku: string | null; tracking: "unit" | "bulk"; total: number; booked: number; onHold: number; free: number; units: AvailUnit[] };

/**
 * /rentals/availability: every rentable item at a fleet location for [start, end) — total, booked (held / out bookings
 * overlapping, an overdue one running to now), on hold (a maintenance hold overlapping, or the unit damaged / under
 * maintenance) and free. Unit-tracked items list their units with the rentals holding them.
 */
export async function availabilityTx(db: Tx, session: Session, q: { locationId: number; start: Date; end: Date }): Promise<AvailRow[]> {
  const bid = session.business!.id;
  const prods = await db.execute<{ id: number; name: string; sku: string | null; tracking: string | null }>(sql`
    select p.id::int, p.name, p.sku, p.rental_tracking as tracking from products p
     where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null order by p.name`);
  if (!prods.length) return [];
  const ids = prods.map((p) => Number(p.id));
  const units = await db.execute<{ id: number; product_id: number; serial_number: string; status: string; booked: boolean; held: boolean; hold_reason: string | null }>(sql`
    select ps.id::int, ps.product_id::int, ps.serial_number, ps.status,
           exists (select 1 from rental_bookings b where b.business_id = ${bid} and b.serial_id = ps.id and ${overlapping(q.start, q.end)}) as booked,
           ${heldFor(sql`ps.id`, q.start, q.end)} as held,
           (select h.reason from serial_holds h where h.serial_id = ps.id and h.business_id = ${bid} and h.released_at is null
              and h.start_at < ${q.end.toISOString()}::timestamptz and coalesce(h.end_at, 'infinity'::timestamptz) > ${q.start.toISOString()}::timestamptz order by h.start_at limit 1) as hold_reason
      from product_serials ps
     where ps.business_id = ${bid} and ps.product_id in ${ids} and ps.location_id = ${q.locationId} and ps.status in ('in_stock', 'rented', 'damaged', 'under_maintenance')
     order by ps.serial_number`);
  const refs = units.length ? await db.execute<{ serial_id: number; id: number; rent_no: string }>(sql`
    select distinct b.serial_id::int, r.id::int, r.rent_no from rental_bookings b join rental_orders r on r.id = b.rental_id
     where b.business_id = ${bid} and b.serial_id in ${units.map((u) => Number(u.id))} and ${overlapping(q.start, q.end)}`) : [];
  const out: AvailRow[] = [];
  for (const p of prods) {
    const tracking = p.tracking === "unit" ? "unit" as const : "bulk" as const;
    if (tracking === "unit") {
      const mine: AvailUnit[] = units.filter((u) => Number(u.product_id) === Number(p.id)).map((u) => ({
        id: Number(u.id), serial: u.serial_number, status: u.status,
        state: u.booked ? "booked" : u.held || u.status === "damaged" || u.status === "under_maintenance" ? "hold" : "free",
        rentals: refs.filter((x) => Number(x.serial_id) === Number(u.id)).map((x) => ({ id: Number(x.id), rentNo: x.rent_no })),
        holdReason: u.hold_reason ?? (u.status === "damaged" || u.status === "under_maintenance" ? u.status.replace(/_/g, " ") : null),
      }));
      const n = (st: AvailUnit["state"]) => mine.filter((u) => u.state === st).length;
      out.push({ productId: Number(p.id), name: p.name, sku: p.sku, tracking, total: mine.length, booked: n("booked"), onHold: n("hold"), free: n("free"), units: mine });
    } else {
      const f = await bulkFree(db, { businessId: bid, productId: Number(p.id), locationId: q.locationId, start: q.start, end: q.end });
      out.push({ productId: Number(p.id), name: p.name, sku: p.sku, tracking, total: f.total.toNumber(), booked: Decimal.min(f.booked, f.total).toNumber(), onHold: 0, free: f.free.toNumber(), units: [] });
    }
  }
  return out;
}
export async function availability(session: Session, q: { locationId: number; start: Date; end: Date }) {
  assertServerSession(session);
  return availabilityTx(await getDb(), session, q);
}

/** One unit's bookings (newest first) and its holds — the availability board's click-through. */
export async function unitBookings(session: Session, serialId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [u] = await db.execute<{ id: number; serial_number: string; status: string; name: string; product_id: number; location: string | null }>(sql`
    select ps.id::int, ps.serial_number, ps.status, p.name, p.id::int product_id, l.name location from product_serials ps join products p on p.id = ps.product_id left join locations l on l.id = ps.location_id
     where ps.id = ${serialId} and ps.business_id = ${bid}`);
  if (!u) return null;
  const own = can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`;
  const bookings = await db.execute<{ id: number; rental_id: number; rent_no: string; customer: string; start_at: string; end_at: string; status: string; returned_at: string | null; return_condition: string | null }>(sql`
    select b.id::int, r.id::int rental_id, r.rent_no, c.display_name customer, b.start_at::text, b.end_at::text, b.status, b.returned_at::text, b.return_condition
      from rental_bookings b join rental_orders r on r.id = b.rental_id join contacts c on c.id = r.contact_id
     where b.business_id = ${bid} and b.serial_id = ${serialId} ${own} order by b.start_at desc limit 100`);
  const holds = await db.execute<{ id: number; start_at: string; end_at: string | null; reason: string | null; released_at: string | null }>(sql`
    select h.id::int, h.start_at::text, h.end_at::text, h.reason, h.released_at::text from serial_holds h where h.business_id = ${bid} and h.serial_id = ${serialId} order by h.start_at desc limit 50`);
  return { unit: { id: Number(u.id), serial: u.serial_number, status: u.status, name: u.name, productId: Number(u.product_id), location: u.location }, bookings: [...bookings], holds: [...holds] };
}

/** Tax categories for the rental tax / delivery tax pickers. */
export async function taxCategoryOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({ id: s.taxCategories.id, name: s.taxCategories.name, rate: s.taxCategories.nominalRate }).from(s.taxCategories)
    .where(and(eq(s.taxCategories.businessId, session.business!.id), eq(s.taxCategories.isActive, true), isNull(s.taxCategories.deletedAt))).orderBy(s.taxCategories.name);
}
export type TaxOption = Awaited<ReturnType<typeof taxCategoryOptions>>[number];

/** Deliveries and return pickups at a fleet in a window (the calendar's trip list and the reminders). */
export async function deliveryTrips(session: Session, q: { locationId: number; from: Date; days: number }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const end = new Date(q.from.getTime() + q.days * 86400000);
  const own = can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`;
  const rows = await db.execute<{ id: number; rent_no: string; customer: string; mobile: string | null; address: string | null; kind: "delivery" | "pickup"; at: string; status: string }>(sql`
    select * from (
      select r.id::int, r.rent_no, c.display_name customer, c.mobile, r.delivery ->> 'address' address, 'delivery' kind, (r.delivery ->> 'at') at, r.status
        from rental_orders r join contacts c on c.id = r.contact_id
       where r.business_id = ${bid} and r.location_id = ${q.locationId} and (r.delivery ->> 'required')::boolean and r.delivery ->> 'at' is not null and r.status in ('confirmed', 'out') ${own}
      union all
      select r.id::int, r.rent_no, c.display_name, c.mobile, r.delivery ->> 'address', 'pickup', (r.delivery ->> 'pickupAt'), r.status
        from rental_orders r join contacts c on c.id = r.contact_id
       where r.business_id = ${bid} and r.location_id = ${q.locationId} and (r.delivery ->> 'required')::boolean and r.delivery ->> 'pickupAt' is not null and r.status in ('confirmed', 'out') ${own}
    ) x where x.at::timestamptz >= ${q.from.toISOString()}::timestamptz and x.at::timestamptz < ${end.toISOString()}::timestamptz order by x.at`);
  return rows.map((r) => ({ id: Number(r.id), rentNo: r.rent_no, customer: r.customer, mobile: r.mobile, address: r.address, kind: r.kind, at: r.at, status: r.status }));
}
