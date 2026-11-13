import "server-only";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { coverLabel } from "./rental-pricing";
import { bulkFree, freeUnits } from "./rental-availability";
import { TIER_HOURS, addonsOf, linesOf, moneyOf, rentalSettings, totalsOf } from "./rental";
import type { Tx } from "./stock";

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
  return sql`r.business_id = ${bid} ${own} ${search}`;
}

export type RentalRow = { id: number; rentNo: string; status: string; customer: string; mobile: string | null; startAt: string; endAt: string; items: number; out: number; back: number; overdue: boolean; total: string; due: string | null; delivery: boolean };

export async function listRentals(session: Session, q: { tab?: string; q?: string; page?: number; pageSize?: number }) {
  assertServerSession(session);
  return listRentalsTx(await getDb(), session, q);
}
export async function listRentalsTx(db: Tx, session: Session, q: { tab?: string; q?: string; page?: number; pageSize?: number }) {
  const tab = (RENTAL_TABS as readonly string[]).includes(q.tab ?? "") ? (q.tab as RentalTab) : "today";
  const page = Math.max(1, q.page ?? 1), size = Math.min(100, q.pageSize ?? 30);
  const where = sql`${scope(session, q.q)} and ${tabWhere(tab, session.business!.timeZone)}`;
  const order = tab === "quotes" || tab === "closed" || tab === "cancelled" || tab === "all" ? sql`r.id desc` : tab === "upcoming" ? sql`r.start_at, r.id` : sql`r.end_at, r.id`;
  const rows = await db.execute<RentalRow>(sql`
    select r.id::int, r.rent_no as "rentNo", r.status, c.display_name as customer, c.mobile, r.start_at::text as "startAt", r.end_at::text as "endAt",
           (select count(*)::int from rental_lines rl where rl.rental_id = r.id) as items,
           (select count(*)::int from rental_bookings b where b.rental_id = r.id and b.status = 'out') as out,
           (select count(*)::int from rental_bookings b where b.rental_id = r.id and b.status = 'returned') as back,
           exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now()) as overdue,
           coalesce(d.grand_total, (select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl where rl.rental_id = r.id), 0)::text as total,
           case when d.status = 'final' then greatest(d.grand_total - d.paid_total, 0)::text end as due,
           coalesce((r.delivery ->> 'required')::boolean, false) as delivery
      from rental_orders r join contacts c on c.id = r.contact_id left join documents d on d.id = r.sale_document_id
     where ${where} order by ${order} limit ${size} offset ${(page - 1) * size}`);
  const [t] = await db.execute<{ n: number }>(sql`select count(*)::int n from rental_orders r join contacts c on c.id = r.contact_id where ${where}`);
  return { rows: [...rows], total: Number(t?.n ?? 0), page, pageSize: size };
}

export async function rentalCounts(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const tz = session.business!.timeZone;
  const parts = RENTAL_TABS.filter((t) => t !== "all").map((t) => sql`count(*) filter (where ${tabWhere(t, tz)})::int as ${sql.identifier(t)}`);
  const [r] = await db.execute<Record<string, number>>(sql`select ${sql.join(parts, sql`, `)} from rental_orders r join contacts c on c.id = r.contact_id where ${scope(session)}`);
  return r ?? {};
}

export async function getRental(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [r] = await db.select().from(s.rentalOrders).where(and(eq(s.rentalOrders.id, id), eq(s.rentalOrders.businessId, bid)));
  if (!r || (!can(session, "rental.view_all") && r.createdBy !== session.user.id)) return null;
  const [contact] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber, email: s.contacts.email }).from(s.contacts).where(eq(s.contacts.id, r.contactId));
  const [location] = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(eq(s.locations.id, r.locationId));
  const lines = await db.execute<{ id: number; product_id: number; name: string; sku: string | null; qty: string; serial_id: number | null; serial: string | null; start_at: string; end_at: string; breakdown: s.RentalBreakdown; rent: string; insurance: boolean; insurance_amount: string; price_override: string | null; override_reason: string | null; deposit: string; late_fee: string; damage: string; tracking: string | null; deposit_default: string | null }>(sql`
    select rl.id::int, rl.product_id::int, p.name, p.sku, rl.qty::text, rl.serial_id::int, ps.serial_number as serial, rl.start_at::text, rl.end_at::text, rl.pricing_breakdown as breakdown,
           rl.rent_amount::text as rent, rl.insurance, rl.insurance_amount::text, rl.price_override::text, rl.override_reason, rl.deposit_amount::text as deposit,
           rl.late_fee::text, rl.damage_charge::text as damage, p.rental_tracking as tracking, p.rental_deposit::text as deposit_default
      from rental_lines rl join products p on p.id = rl.product_id left join product_serials ps on ps.id = rl.serial_id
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
  const full = totalsOf(r, rawLines.map((l) => ({ ...l, billedRent: "0", billedInsurance: "0" })), addons);
  const total = money.bill && money.bill.status !== "cancelled" ? money.bill.total : t.total;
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
    money: { ...money, total, discount: t.discount, fullTotal: full.total, addons: t.addons, interimBilled: interim.reduce((a, x) => a.plus(x.amount), new Decimal(0)).toFixed(2), interimDue: interimDue.toFixed(2) },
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

export type RentableItem = { id: number; name: string; sku: string | null; tracking: "unit" | "bulk"; deposit: string; rates: Array<{ tier: string; price: string; insurancePrice: string | null }>; total: string; free: string; units: Array<{ id: number; serial: string; free: boolean }> };

/** Rentable products matching a search, with free / total for the dates at the fleet location and their free units. */
export async function searchRentableTx(db: Tx, session: Session, q: { q?: string; locationId: number; start: Date; end: Date; excludeRentalId?: number | null; limit?: number }): Promise<RentableItem[]> {
  const bid = session.business!.id;
  const term = q.q?.trim() ? `%${q.q.trim()}%` : null;
  const prods = await db.execute<{ id: number; name: string; sku: string | null; tracking: string | null; deposit: string | null }>(sql`
    select p.id::int, p.name, p.sku, p.rental_tracking as tracking, p.rental_deposit::text as deposit from products p
     where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null ${term ? sql`and (p.name ilike ${term} or p.sku ilike ${term})` : sql``}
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
      rates: rates.filter((r) => r.productId === Number(p.id)).map((r) => ({ tier: r.tier, price: r.price, insurancePrice: r.insurancePrice })),
      total: total.toString(), free: free.toString(), units: mine.map((u) => ({ id: Number(u.id), serial: u.serial_number, free: u.free })),
    });
  }
  return out;
}

export type RateItem = { id: number; name: string; sku: string | null; serialised: boolean; isRentable: boolean; tracking: "unit" | "bulk"; deposit: string | null; rates: Record<string, { price: string; insurancePrice: string | null }>; units: number; damaged: Array<{ id: number; serial: string; status: string }> };

/** Products for the Rental items & rates screen: rentable ones first, then the rest matching the search. */
export async function rentalItems(session: Session, q: { q?: string; all?: boolean }): Promise<RateItem[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const term = q.q?.trim() ? `%${q.q.trim()}%` : null;
  const rows = await db.execute<{ id: number; name: string; sku: string | null; serialised: boolean; is_rentable: boolean; tracking: string | null; deposit: string | null; units: number }>(sql`
    select p.id::int, p.name, p.sku, p.enable_serial_numbers as serialised, p.is_rentable, p.rental_tracking as tracking, p.rental_deposit::text as deposit,
           (select count(*)::int from product_serials ps join locations l on l.id = ps.location_id where ps.product_id = p.id and l.is_rental_fleet and ps.status in ('in_stock', 'rented')) as units
      from products p
     where p.business_id = ${bid} and p.deleted_at is null and coalesce(p.sku, '') not like 'SVC-%' and coalesce(p.sku, '') not like 'CUSTOM-%'
       ${term ? sql`and (p.name ilike ${term} or p.sku ilike ${term})` : q.all ? sql`` : sql`and p.is_rentable`}
     order by p.is_rentable desc, p.name limit 60`);
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const rates = await db.select().from(s.rentalRates).where(and(eq(s.rentalRates.businessId, bid), sql`${s.rentalRates.productId} in ${ids}`));
  const damaged = await db.execute<{ id: number; product_id: number; serial_number: string; status: string }>(sql`
    select ps.id::int, ps.product_id::int, ps.serial_number, ps.status from product_serials ps join locations l on l.id = ps.location_id
     where ps.business_id = ${bid} and ps.product_id in ${ids} and l.is_rental_fleet and ps.status in ('damaged', 'under_maintenance') order by ps.serial_number`);
  return rows.map((r) => ({
    id: Number(r.id), name: r.name, sku: r.sku, serialised: r.serialised, isRentable: r.is_rentable, tracking: r.tracking === "unit" ? "unit" : "bulk", deposit: r.deposit, units: Number(r.units),
    rates: Object.fromEntries(rates.filter((x) => x.productId === Number(r.id)).map((x) => [x.tier, { price: x.price, insurancePrice: x.insurancePrice }])),
    damaged: damaged.filter((d) => Number(d.product_id) === Number(r.id)).map((d) => ({ id: Number(d.id), serial: d.serial_number, status: d.status })),
  }));
}

export type CalendarRow = { key: string; label: string; sub: string; bulkTotal: number | null; cells: Array<{ booked: number; overdue: boolean; hold?: boolean; rentals: Array<{ id: number; rentNo: string }> }> };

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
  const bookings = await db.execute<{ serial_id: number | null; product_id: number; qty: string; start_at: string; end_at: string; booked_end: string; overdue: boolean; rental_id: number; rent_no: string }>(sql`
    select b.serial_id::int, b.product_id::int, b.qty::text, b.start_at::text, (case when b.status = 'out' then greatest(b.end_at, now()) else b.end_at end)::text as end_at,
           b.end_at::text as booked_end, (b.status = 'out' and b.end_at < now()) as overdue, r.id::int as rental_id, r.rent_no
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
    return { booked: hit.reduce((x, b) => x + Number(b.qty), 0), overdue: hit.some((b) => b.overdue && z > new Date(b.booked_end).getTime()), rentals: [...seen].map(([id, rentNo]) => ({ id, rentNo })) };
  });
  const rows: CalendarRow[] = [
    ...units.map((u) => { const hc = holdCells(Number(u.id)); return { key: `u${u.id}`, label: u.name, sub: u.serial_number + (u.status === "damaged" || u.status === "under_maintenance" ? ` · ${u.status.replace(/_/g, " ")}` : ""), bulkTotal: null, cells: cellsFor((b) => Number(b.serial_id) === Number(u.id)).map((c, i) => ({ ...c, hold: hc[i]! })) }; }),
    ...bulk.map((p) => ({ key: `p${p.id}`, label: p.name, sub: `${Number(p.total)} in fleet`, bulkTotal: Number(p.total), cells: cellsFor((b) => b.serial_id == null && Number(b.product_id) === Number(p.id)) })),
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
