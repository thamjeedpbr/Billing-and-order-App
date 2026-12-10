import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { type Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { saleSchema, saveSaleTx, paymentSchema, requireAccounts } from "./sale-post";
import { syncDocumentCommissions } from "./commissions";
import { advancesFor } from "./shop-common";
import { assertBulkFree, assertUnitFree, overlapping, pickFreeUnit } from "./rental-availability";
import { coverLabel, quoteLine } from "./rental-pricing";
import {
  TIER_HOURS, addonRowFor, addonsOf, event, linesOf, lockRental, buildBill, previewTotals, priceLines, products, ratesFor, rentTax, rentalSettings, stampAgent, syncBill, totalsOf, type Rental,
  moneyOf,
} from "./rental";
import { serviceProduct } from "./shop-common";
import { PERMISSION_KEYS } from "@/lib/auth/permissions";
import { logEvent } from "@/lib/db/log";

/**
 * Rental extras (modules/rental.md §Features 2, 5, 6; docs/25 M4): swap a unit, add-ons, an extra item on a running
 * rental, maintenance holds, interim bills for long rentals, and the customer's public quote. Transaction functions on
 * the caller's transaction, like services/rental.ts.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const optMoney = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable());
const optDate = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.date().nullable());
const text = z.preprocess((v) => (v === "" ? null : v), z.string().trim().nullable()).default(null);

// ───────────────────────────── swap ─────────────────────────────
export const swapSchema = z.object({
  id: z.coerce.number().int(),
  bookingId: z.coerce.number().int(),
  /** null = the first free unit of the same item */
  serialId: optInt.default(null),
  /** what happens to the unit taken off the rental */
  oldStatus: z.enum(["in_stock", "damaged", "under_maintenance"]).default("damaged"),
  reason: z.string().trim().min(1, "Say why the unit is swapped"),
});

/**
 * Replace a unit (faulty, or the customer wants another). Booked (held): the booking simply points at the new unit.
 * Out: the old booking becomes `swapped` (back now), a new booking runs from now to the same end on the new unit, which
 * is marked rented. The price stays the same; the bill's line names the new serial.
 */
export async function swapUnitTx(tx: Tx, session: Session, input: z.infer<typeof swapSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "confirmed" && r.status !== "out") throw new AppError(`A rental that is ${r.status} can't swap units`);
  const [b] = await tx.select().from(s.rentalBookings).where(and(eq(s.rentalBookings.id, input.bookingId), eq(s.rentalBookings.rentalId, r.id), eq(s.rentalBookings.businessId, bid))).for("update");
  if (!b) throw new AppError("Unknown item on this rental");
  if (!b.serialId) throw new AppError("Only items rented by unit (serial number) can be swapped");
  if (b.status !== "held" && b.status !== "out") throw new AppError("That item is not booked or out");
  const now = new Date();
  const start = b.status === "out" ? now : b.startAt;
  if (!(b.endAt > start)) throw new AppError("This item is already past its end — take it back instead");
  const [others] = await tx.execute<{ ids: number[] | null }>(sql`select array_agg(serial_id::int) ids from rental_bookings where rental_id = ${r.id} and status in ('held', 'out') and serial_id is not null`);
  const onRental = (others?.ids ?? []).map(Number);
  let serialId = input.serialId;
  if (!serialId) {
    serialId = await pickFreeUnit(tx, { businessId: bid, productId: b.productId, locationId: r.locationId, start, end: b.endAt, skip: onRental, excludeRentalId: r.id });
    if (!serialId) throw new AppError("No other free unit of this item for the rest of the period");
  }
  if (onRental.includes(serialId)) throw new AppError("That unit is already on this rental", "serialId");
  const newSn = await assertUnitFree(tx, { businessId: bid, serialId, productId: b.productId, locationId: r.locationId, start, end: b.endAt, excludeRentalId: r.id });
  const [old] = await tx.select({ n: s.productSerials.serialNumber, status: s.productSerials.status }).from(s.productSerials).where(eq(s.productSerials.id, b.serialId));
  const setOld = async (from: string) => {
    if (input.oldStatus === from) return;
    await tx.update(s.productSerials).set({ status: input.oldStatus, updatedAt: now }).where(eq(s.productSerials.id, b.serialId!));
    await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: b.serialId!, event: "status_changed", fromStatus: from, toStatus: input.oldStatus, locationId: r.locationId, note: `Swapped out of ${r.rentNo}: ${input.reason}`, userId: session.user.id, at: now });
  };
  if (b.status === "held") {
    await tx.update(s.rentalBookings).set({ serialId }).where(eq(s.rentalBookings.id, b.id));
    if (old?.status === "in_stock") await setOld("in_stock");
  } else {
    const [u] = await tx.execute<{ status: string; location_id: number | null }>(sql`select status, location_id::int from product_serials where id = ${serialId} and business_id = ${bid} for update`);
    if (!u || u.status !== "in_stock" || Number(u.location_id) !== r.locationId) throw new AppError(`${newSn} is ${u?.status?.replace(/_/g, " ") ?? "missing"} — it can't go out now`, "serialId");
    const [nb] = await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: b.rentalLineId, productId: b.productId, serialId, qty: "1", startAt: now, endAt: b.endAt, status: "out", handedOverAt: now }).returning({ id: s.rentalBookings.id });
    await tx.update(s.rentalBookings).set({ status: "swapped", returnedAt: now, returnCondition: input.oldStatus === "damaged" ? "damaged" : "good", swappedToBookingId: nb!.id, note: input.reason }).where(eq(s.rentalBookings.id, b.id));
    await tx.update(s.productSerials).set({ status: "rented", updatedAt: now }).where(eq(s.productSerials.id, serialId));
    await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId, event: "rented", fromStatus: "in_stock", toStatus: "rented", locationId: r.locationId, note: `${r.rentNo} (swap)`, userId: session.user.id, at: now });
    if (input.oldStatus === "in_stock") {
      await tx.update(s.productSerials).set({ status: "in_stock", updatedAt: now }).where(eq(s.productSerials.id, b.serialId));
      await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: b.serialId, event: "status_changed", fromStatus: "rented", toStatus: "in_stock", locationId: r.locationId, note: `Swapped out of ${r.rentNo}: ${input.reason}`, userId: session.user.id, at: now });
    } else await setOld("rented");
  }
  await tx.update(s.rentalLines).set({ serialId }).where(and(eq(s.rentalLines.id, b.rentalLineId), eq(s.rentalLines.rentalId, r.id)));
  if (r.saleDocumentId) await syncBill(tx, session, r);
  // the old unit out of service: its later bookings on other rentals now have no unit to go out
  const affected = input.oldStatus === "in_stock" ? [] : await swapImpactTx(tx, session, r.id, b.serialId);
  await event(tx, session, r.id, "swapped", `${old?.n ?? "unit"} → ${newSn} (${input.reason}; old unit ${input.oldStatus.replace(/_/g, " ")})${affected.length ? ` · bookings to re-plan: ${affected.map((a) => a.rentNo).join(", ")}` : ""}`);
  return { id: r.id, serialId, serial: newSn, affected };
}

// ───────────────────────────── add-ons ─────────────────────────────
export const addonSchema = z.object({
  id: optInt.default(null),
  productId: optInt.default(null),
  name: z.string().trim().min(1, "Give the add-on a name"),
  description: text,
  pricing: z.enum(["free", "flat", "tier"]).default("flat"),
  flatPrice: optMoney.default(null),
  tierPrices: z.record(z.string(), optMoney).default({}),
  sortOrder: z.coerce.number().int().default(0),
  isActive: z.boolean().default(true),
});

/** Create / edit an add-on (lens, tripod, charger, delivery helper): free, flat per rental, or priced per tier. */
export async function saveAddonTx(tx: Tx, session: Session, input: z.infer<typeof addonSchema>) {
  const bid = session.business!.id;
  if (input.productId) {
    const [p] = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.id, input.productId), eq(s.products.businessId, bid), isNull(s.products.deletedAt)));
    if (!p) throw new AppError("Unknown product", "productId");
  }
  const tiers: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.tierPrices)) {
    if (v == null) continue;
    if (TIER_HOURS[k] == null) throw new AppError(`Unknown tier ${k}`, "tierPrices");
    tiers[k] = Number(new Decimal(v).toFixed(2));
  }
  if (input.pricing === "flat" && input.flatPrice == null) throw new AppError("Give the flat price", "flatPrice");
  if (input.pricing === "tier" && !Object.keys(tiers).length) throw new AppError("Give a price for at least one tier", "tierPrices");
  const row = {
    productId: input.productId, name: input.name, description: input.description, pricing: input.pricing,
    flatPrice: input.pricing === "flat" ? new Decimal(input.flatPrice!).toFixed(4) : null, tierPrices: input.pricing === "tier" ? tiers : null,
    sortOrder: input.sortOrder, isActive: input.isActive,
  };
  if (input.id) {
    const [up] = await tx.update(s.rentalAddons).set({ ...row, updatedAt: new Date() }).where(and(eq(s.rentalAddons.id, input.id), eq(s.rentalAddons.businessId, bid))).returning({ id: s.rentalAddons.id });
    if (!up) throw new AppError("Add-on not found");
    return { id: up.id };
  }
  const [made] = await tx.insert(s.rentalAddons).values({ businessId: bid, ...row }).returning({ id: s.rentalAddons.id });
  return { id: made!.id };
}

export const rentalAddonSchema = z.object({
  id: z.coerce.number().int(),
  /** a defined add-on; null = a one-off extra typed here (needs rental.edit_price) */
  addonId: optInt.default(null),
  name: text,
  price: optMoney.default(null),
  /** the rented item it goes with (tax and tier come from it); null = the whole rental */
  productId: optInt.default(null),
  qty: z.coerce.number().positive("Qty must be more than 0").default(1),
});

/** Put an add-on on a rental (quote, booked or out). Priced by the server; tier add-ons follow the dates. */
export async function addRentalAddonTx(tx: Tx, session: Session, input: z.infer<typeof rentalAddonSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (!["draft", "confirmed", "out"].includes(r.status)) throw new AppError(`Add-ons can't be added to a rental that is ${r.status}`);
  const lines = await linesOf(tx, r.id);
  const { productId, ...row } = await addonRowFor(tx, session, lines, input);
  const qty = new Decimal(input.qty);
  const [made] = await tx.insert(s.rentalOrderAddons).values({ businessId: bid, rentalId: r.id, productId, ...row, qty: qty.toFixed(4), amount: new Decimal(row.unitPrice).mul(qty).toFixed(2), createdBy: session.user.id }).returning({ id: s.rentalOrderAddons.id });
  if (r.saleDocumentId) await syncBill(tx, session, r);
  await event(tx, session, r.id, "addon_added", `${row.name}${qty.gt(1) ? ` × ${qty.toString()}` : ""}`, new Decimal(row.unitPrice).mul(qty));
  return { id: made!.id };
}

export const removeAddonSchema = z.object({ id: z.coerce.number().int(), addonLineId: z.coerce.number().int() });
export async function removeRentalAddonTx(tx: Tx, session: Session, input: z.infer<typeof removeAddonSchema>) {
  const r = await lockRental(tx, session, input.id);
  if (!["draft", "confirmed", "out"].includes(r.status)) throw new AppError(`A rental that is ${r.status} can't change its add-ons`);
  const [row] = await tx.delete(s.rentalOrderAddons).where(and(eq(s.rentalOrderAddons.id, input.addonLineId), eq(s.rentalOrderAddons.rentalId, r.id), isNull(s.rentalOrderAddons.returnCondition))).returning({ name: s.rentalOrderAddons.name });
  if (!row) throw new AppError("Add-on not found on this rental");
  if (r.saleDocumentId) await syncBill(tx, session, r);
  await event(tx, session, r.id, "addon_removed", row.name);
  return { id: r.id };
}

// ───────────────────────────── extra item on a running rental ─────────────────────────────
export const addItemSchema = z.object({
  id: z.coerce.number().int(),
  productId: z.coerce.number().int(),
  qty: z.coerce.number().positive("Qty must be more than 0").default(1),
  serialId: optInt.default(null),
  insurance: z.boolean().default(false),
  depositAmount: optMoney.default(null),
  /** null = the rental's end */
  endAt: optDate.default(null),
});

/**
 * Add an item to a booked or running rental. Booked: held from the rental's start. Out: it goes out now (handed over
 * with this step) and runs to the end. Priced, checked and billed like the rest.
 */
export async function addItemTx(tx: Tx, session: Session, input: z.infer<typeof addItemSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "confirmed" && r.status !== "out") throw new AppError(r.status === "draft" ? "Edit the quote to add items" : `A rental that is ${r.status} can't take more items`);
  const now = new Date();
  const out = r.status === "out";
  const startAt = out ? now : r.startAt;
  const endAt = input.endAt ?? r.endAt;
  if (!(endAt > startAt)) throw new AppError("The end must be after now", "endAt");
  const priced = await priceLines(tx, session, { startAt, endAt, lines: [{ productId: input.productId, qty: input.qty, serialId: input.serialId, insurance: input.insurance, depositAmount: input.depositAmount, priceOverride: null, overrideReason: null, forceTier: null, manualBreakdown: null, startAt: null, endAt: null }] }, { checkOverride: false });
  const used: number[] = [];
  let deposit = new Decimal(0);
  for (const p of priced) {
    const [l] = await tx.insert(s.rentalLines).values({
      businessId: bid, rentalId: r.id, productId: p.productId, qty: p.qty.toFixed(4), serialId: p.serialId, startAt, endAt, pricingBreakdown: p.breakdown,
      rentAmount: p.rent, insurance: p.insurance, insuranceAmount: p.insuranceAmount, depositAmount: p.deposit.toFixed(4), insuranceTerms: p.insuranceTerms,
    }).returning({ id: s.rentalLines.id });
    deposit = deposit.plus(p.deposit);
    if (p.tracking === "unit") {
      let serialId = p.serialId;
      if (!serialId) {
        serialId = await pickFreeUnit(tx, { businessId: bid, productId: p.productId, locationId: r.locationId, start: startAt, end: endAt, skip: used });
        if (!serialId) throw new AppError(`${p.name}: no free unit at the fleet for those dates`);
        await tx.update(s.rentalLines).set({ serialId }).where(eq(s.rentalLines.id, l!.id));
      }
      used.push(serialId);
      const sn = await assertUnitFree(tx, { businessId: bid, serialId, productId: p.productId, locationId: r.locationId, start: startAt, end: endAt });
      if (out) {
        const [u] = await tx.execute<{ status: string }>(sql`select status from product_serials where id = ${serialId}`);
        if (u?.status !== "in_stock") throw new AppError(`${sn} is ${u?.status?.replace(/_/g, " ")} — it can't go out now`);
        await tx.update(s.productSerials).set({ status: "rented", updatedAt: now }).where(eq(s.productSerials.id, serialId));
        await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId, event: "rented", fromStatus: "in_stock", toStatus: "rented", locationId: r.locationId, note: r.rentNo, userId: session.user.id, at: now });
      }
      await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: l!.id, productId: p.productId, serialId, qty: "1", startAt, endAt, status: out ? "out" : "held", handedOverAt: out ? now : null });
    } else {
      await assertBulkFree(tx, { businessId: bid, productId: p.productId, locationId: r.locationId, start: startAt, end: endAt, qty: p.qty, name: p.name });
      await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: l!.id, productId: p.productId, serialId: null, qty: p.qty.toFixed(4), startAt, endAt, status: out ? "out" : "held", handedOverAt: out ? now : null });
    }
  }
  const newEnd = endAt > r.endAt ? endAt : r.endAt;
  const [up] = await tx.update(s.rentalOrders).set({ depositRequired: sql`${s.rentalOrders.depositRequired} + ${deposit.toFixed(4)}`, endAt: newEnd, updatedAt: now }).where(eq(s.rentalOrders.id, r.id)).returning() as [Rental];
  await syncBill(tx, session, up);
  const p0 = priced[0]!;
  await event(tx, session, r.id, "item_added", `${p0.name}${priced.length > 1 ? ` × ${priced.length}` : p0.qty.gt(1) ? ` × ${p0.qty.toString()}` : ""}${out ? " — handed over now" : ""}`, priced.reduce((a, x) => a.plus(x.rent).plus(x.insuranceAmount), new Decimal(0)));
  return { id: r.id };
}

// ───────────────────────────── maintenance holds ─────────────────────────────
export const holdSchema = z.object({
  serialId: z.coerce.number().int(),
  startAt: optDate.default(null),
  endAt: optDate.default(null),
  reason: z.string().trim().min(1, "Say why the unit is on hold"),
});

/**
 * Block a unit for a time range (or until released). Refused when a booking overlaps. A hold that is current now marks
 * the unit `under_maintenance`; a future one only blocks bookings until `rentalDailyTx` flips it when it starts.
 */
export async function createHoldTx(tx: Tx, session: Session, input: z.infer<typeof holdSchema>) {
  const bid = session.business!.id;
  const now = new Date();
  const start = input.startAt ?? now;
  if (input.endAt && !(input.endAt > start)) throw new AppError("The end must be after the start", "endAt");
  const [u] = await tx.execute<{ id: number; serial_number: string; status: string; location_id: number | null }>(sql`
    select id::int, serial_number, status, location_id::int from product_serials where id = ${input.serialId} and business_id = ${bid} for update`);
  if (!u) throw new AppError("Unknown unit", "serialId");
  if (!["in_stock", "rented", "under_maintenance", "damaged"].includes(u.status)) throw new AppError(`${u.serial_number} is ${u.status.replace(/_/g, " ")}`, "serialId");
  const end = input.endAt ?? new Date("9999-12-31T00:00:00Z");
  const [hit] = await tx.execute<{ rent_no: string }>(sql`
    select r.rent_no from rental_bookings b join rental_orders r on r.id = b.rental_id
     where b.business_id = ${bid} and b.serial_id = ${u.id} and ${overlapping(start, end)} limit 1`);
  if (hit) throw new AppError(`${u.serial_number} is booked on ${hit.rent_no} in that time — swap it off that rental first`, "serialId");
  const [made] = await tx.insert(s.serialHolds).values({ businessId: bid, serialId: u.id, kind: "maintenance", startAt: start, endAt: input.endAt, reason: input.reason, createdBy: session.user.id }).returning({ id: s.serialHolds.id });
  if (start <= now && u.status === "in_stock") {
    await tx.update(s.productSerials).set({ status: "under_maintenance", updatedAt: now }).where(eq(s.productSerials.id, u.id));
    await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: u.id, event: "status_changed", fromStatus: "in_stock", toStatus: "under_maintenance", locationId: u.location_id, note: `Maintenance hold: ${input.reason}`, userId: session.user.id, at: now });
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "serial_hold", entityId: made!.id, action: "created", changes: { serialId: u.id, start, end: input.endAt, reason: input.reason } });
  return { id: made!.id };
}

/** End a hold now: the unit is bookable again (back in stock when no other hold is current). */
export async function releaseHoldTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const now = new Date();
  const [h] = await tx.update(s.serialHolds).set({ releasedAt: now, releasedBy: session.user.id }).where(and(eq(s.serialHolds.id, id), eq(s.serialHolds.businessId, bid), isNull(s.serialHolds.releasedAt))).returning();
  if (!h) throw new AppError("Hold not found");
  await backInService(tx, bid, h.serialId, session.user.id);
  return { id: h.id };
}

async function backInService(tx: Tx, bid: number, serialId: number, userId: number | null) {
  const now = new Date();
  const [cur] = await tx.execute<{ n: number }>(sql`select count(*)::int n from serial_holds where serial_id = ${serialId} and released_at is null and start_at <= now() and coalesce(end_at, 'infinity'::timestamptz) > now()`);
  if (Number(cur?.n ?? 0) > 0) return;
  const [u] = await tx.update(s.productSerials).set({ status: "in_stock", updatedAt: now }).where(and(eq(s.productSerials.id, serialId), eq(s.productSerials.businessId, bid), eq(s.productSerials.status, "under_maintenance"))).returning({ loc: s.productSerials.locationId });
  if (u) await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId, event: "status_changed", fromStatus: "under_maintenance", toStatus: "in_stock", locationId: u.loc, note: "Maintenance hold ended", userId, at: now });
}

/**
 * The daily rental job (`rental.daily`, VPS timer): holds starting today mark their unit under maintenance; holds that
 * ran out are closed and the unit goes back in stock; monthly rentals get their automatic interim bill
 * (autoMonthlyBillsTx). Returns what it changed.
 */
export async function rentalDailyTx(tx: Tx, businessId: number) {
  const now = new Date();
  const starting = await tx.execute<{ serial_id: number; reason: string | null; location_id: number | null }>(sql`
    select distinct h.serial_id::int, h.reason, ps.location_id::int from serial_holds h join product_serials ps on ps.id = h.serial_id
     where h.business_id = ${businessId} and h.released_at is null and h.start_at <= now() and coalesce(h.end_at, 'infinity'::timestamptz) > now() and ps.status = 'in_stock'`);
  for (const h of starting) {
    await tx.update(s.productSerials).set({ status: "under_maintenance", updatedAt: now }).where(eq(s.productSerials.id, h.serial_id));
    await tx.insert(s.productSerialEvents).values({ businessId, serialId: h.serial_id, event: "status_changed", fromStatus: "in_stock", toStatus: "under_maintenance", locationId: h.location_id, note: `Maintenance hold: ${h.reason ?? ""}`, at: now });
  }
  const ended = await tx.update(s.serialHolds).set({ releasedAt: now }).where(and(eq(s.serialHolds.businessId, businessId), isNull(s.serialHolds.releasedAt), sql`${s.serialHolds.endAt} <= now()`)).returning({ serialId: s.serialHolds.serialId });
  for (const id of new Set(ended.map((e) => e.serialId))) await backInService(tx, businessId, id, null);
  const monthly = await autoMonthlyBillsTx(tx, businessId, now);
  return { started: starting.length, ended: ended.length, monthlyBills: monthly.billed, monthlyBillsFailed: monthly.failed };
}

// ───────────────────────────── interim bills ─────────────────────────────
export const interimSchema = z.object({
  id: z.coerce.number().int(),
  /** bill the rent up to this moment (default now) */
  upTo: optDate.default(null),
  useAdvance: z.boolean().default(true),
  payments: z.array(paymentSchema).default([]),
});

/**
 * Long rentals: bill the rent for the time so far as its own final bill, and carry on. Per line, the cheapest cover of
 * the elapsed time (never more than the line's rent) less what earlier interim bills charged; insurance the same.
 * A percentage discount applies to it too; a fixed discount stays on the final bill. The draft final bill then carries
 * only the rest, so the rental's total never changes.
 */
export async function interimBillTx(tx: Tx, session: Session, input: z.infer<typeof interimSchema>, opts: { auto?: boolean } = {}) {
  await requireAccounts(tx, session.business!.id, input.payments ?? []);
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "out") throw new AppError(r.status === "confirmed" ? "Hand it over first" : `A rental that is ${r.status} can't get an interim bill`);
  const now = new Date();
  const upTo = input.upTo ?? now;
  const from = r.billedUntil ?? r.startAt;
  if (upTo.getTime() > now.getTime() + 60000) throw new AppError("An interim bill can't be for time still to come", "upTo");
  if (!(upTo > from)) throw new AppError("Nothing new to bill since the last interim bill", "upTo");
  if (upTo >= r.endAt) throw new AppError("The rental period is over — take the items back and Bill & settle");
  const grace = rentalSettings(session.business!.settings).graceMinutes;
  const lines = await linesOf(tx, r.id);
  const rates = await ratesFor(tx, bid, lines.map((l) => l.productId));
  const prods = await products(tx, bid, lines.map((l) => l.productId));
  const svc = await serviceProduct(tx, bid, "rental_charge");
  const bill: Array<{ variationId: number; quantity: number; unitPrice: number; priceMode: "inclusive" | "exclusive"; taxCategoryId: number | null; description: string }> = [];
  const updates: Array<{ id: number; rent: Decimal; ins: Decimal }> = [];
  for (const l of lines) {
    if (!(l.startAt < upTo)) continue;
    const end = upTo < l.endAt ? upTo : l.endAt;
    const q = quoteLine({ rates: rates.get(l.productId) ?? [], start: l.startAt, end, qty: l.qty, insurance: l.insurance, graceMinutes: grace });
    const totalHours = Math.max(1, (l.endAt.getTime() - l.startAt.getTime()) / 3600000);
    // an overridden price is shared by time
    const soFarRent = l.priceOverride != null ? new Decimal(l.priceOverride).mul(Math.min(1, (end.getTime() - l.startAt.getTime()) / 3600000 / totalHours)).toDecimalPlaces(2) : Decimal.min(q.rent, l.rentAmount);
    const soFarIns = Decimal.min(q.insurance, l.insuranceAmount);
    const rent = Decimal.max(soFarRent.minus(l.billedRent ?? 0), 0), ins = Decimal.max(soFarIns.minus(l.billedInsurance ?? 0), 0);
    if (rent.lte(0) && ins.lte(0)) continue;
    const name = prods.get(l.productId)?.name ?? "Item";
    // the item's rental tax (its rent tax category, else its own) in its price mode, as on the final bill
    const { taxCategoryId: tax, priceMode } = rentTax(prods.get(l.productId));
    if (rent.gt(0)) bill.push({ variationId: svc.variationId, quantity: 1, unitPrice: Number(rent.toFixed(2)), priceMode, taxCategoryId: tax, description: `${name} — rent so far (${coverLabel(q.parts)})` });
    if (ins.gt(0)) bill.push({ variationId: svc.variationId, quantity: 1, unitPrice: Number(ins.toFixed(2)), priceMode, taxCategoryId: tax, description: `Insurance so far — ${name}` });
    updates.push({ id: l.id, rent, ins });
  }
  if (!bill.length) throw new AppError("Nothing new to bill yet — the time so far is already covered");
  // tax included (rates may be set without tax)
  const gross = new Decimal((await previewTotals(tx, bid, r, { lines: bill, discount: 0 })).total);
  const discount = r.discountType === "percentage" ? gross.mul(r.discountValue).div(100).toDecimalPlaces(2) : new Decimal(0);
  const total = gross.minus(discount);
  const adv = input.useAdvance ? Decimal.min(Decimal.max(new Decimal((await advancesFor(tx, bid, "rental", r.id)).left), 0), total) : new Decimal(0);
  const res = await saveSaleTx(tx, session, saleSchema.parse({
    status: "final", subType: "rental", contactId: r.contactId, locationId: r.locationId, referenceNo: r.rentNo, notes: `Rental ${r.rentNo} — interim bill to ${upTo.toISOString().slice(0, 16).replace("T", " ")}`,
    lines: bill, ...(discount.gt(0) ? { discountType: "fixed", discountValue: Number(discount.toFixed(2)) } : {}), walletAmount: Number(adv.toFixed(2)), walletPrefer: { refType: "rental", refIds: [r.id] }, payments: input.payments,
  }));
  for (const u of updates) await tx.update(s.rentalLines).set({ billedRent: sql`${s.rentalLines.billedRent} + ${u.rent.toFixed(4)}`, billedInsurance: sql`${s.rentalLines.billedInsurance} + ${u.ins.toFixed(4)}` }).where(eq(s.rentalLines.id, u.id));
  await tx.insert(s.rentalInterimBills).values({ businessId: bid, rentalId: r.id, documentId: res.id, periodStart: from, periodEnd: upTo, amount: total.toFixed(4), createdBy: session.user.id });
  await stampAgent(tx, r, res.id);
  // the bill is linked to its rental only now: its commission (rental module, the person who made the rental) is due now
  await syncDocumentCommissions(tx, session, res.id);
  const [up] = await tx.update(s.rentalOrders).set({ billedUntil: upTo, updatedAt: now }).where(eq(s.rentalOrders.id, r.id)).returning() as [Rental];
  // a fixed discount larger than what is left would be capped by totalsOf; the final bill follows
  await syncBill(tx, session, up);
  if (opts.auto) {
    // the job, not a person: the timeline row carries no user
    await tx.insert(s.rentalEvents).values({ businessId: bid, rentalId: r.id, event: "interim_billed", note: `Monthly bill (automatic) ${res.docNo ?? ""} for the time to ${upTo.toISOString()}${adv.gt(0) ? ` · ${adv.toFixed(2)} from the advance` : ""}`, amount: total.toFixed(4), userId: null });
  } else await event(tx, session, r.id, "interim_billed", `Bill ${res.docNo ?? ""} for the time to ${upTo.toISOString()}`, total);
  return { id: r.id, billId: res.id, docNo: res.docNo ?? null, total: total.toFixed(2) };
}

// ───────────────────────────── automatic monthly interim bills ─────────────────────────────
export const MONTH_MS = TIER_HOURS.month! * 3600000;

/**
 * A monthly-rate rental (a line priced on the month tier) is billed every 30 days from its start while it is out:
 * the latest month boundary that has passed, if it is after what is already billed and before the rental's end (the
 * last stretch goes on the final bill at Bill & settle). null = nothing due now.
 */
export function monthlyBillDue(r: Pick<Rental, "startAt" | "endAt" | "billedUntil">, now: Date): Date | null {
  const months = Math.floor((now.getTime() - r.startAt.getTime()) / MONTH_MS);
  if (months < 1) return null;
  const upTo = new Date(r.startAt.getTime() + months * MONTH_MS);
  const from = r.billedUntil ?? r.startAt;
  if (!(upTo.getTime() > from.getTime()) || !(upTo.getTime() < r.endAt.getTime())) return null;
  return upTo;
}

/**
 * The job's own session for one business: acting for the person who made the rental, with every permission (the
 * business turned the automatic bill on in Settings › Rental). Never reaches the browser.
 */
async function jobSession(tx: Tx, businessId: number, userId: number, locationId: number): Promise<Session | null> {
  const [business] = await tx.select().from(s.businesses).where(eq(s.businesses.id, businessId));
  const [user] = await tx.select().from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, businessId)));
  if (!business || !user) return null;
  return { user, business, permissions: new Set(PERMISSION_KEYS), denied: new Set<string>(), locationIds: [locationId], start: { homeScreen: "dashboard", posUiMode: null } } as unknown as Session;
}

/**
 * Part of the hourly `rental_daily` job: every monthly-rate rental still out whose month has passed gets its interim
 * bill (advance first, the rest due on the customer's account). Idempotent — `billed_until` moves to the boundary
 * under the rental's row lock, so a second run (or a parallel one) finds nothing due. One rental failing (its own
 * savepoint) never stops the others. Off when Settings › Rental › "Bill monthly rentals every month" is off.
 */
export async function autoMonthlyBillsTx(tx: Tx, businessId: number, now = new Date()) {
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b || !rentalSettings(b.settings).autoMonthlyBill) return { billed: 0, failed: 0 };
  const due = await tx.execute<{ id: number; created_by: number | null; location_id: number }>(sql`
    select r.id::int, r.created_by::int, r.location_id::int from rental_orders r
     where r.business_id = ${businessId} and r.status = 'out'
       -- same rule as monthlyBillDue: the latest 30-day boundary since the start is past what is billed (a manual
       -- interim bill mid-month must not push the next automatic one a whole month later)
       and r.start_at + (${MONTH_MS / 1000} * interval '1 second') <= ${now.toISOString()}::timestamptz
       and r.start_at + floor(extract(epoch from (${now.toISOString()}::timestamptz - r.start_at)) / ${MONTH_MS / 1000}) * (${MONTH_MS / 1000} * interval '1 second')
           > coalesce(r.billed_until, r.start_at)
       and r.start_at + (${MONTH_MS / 1000} * interval '1 second') < r.end_at
       and exists (select 1 from rental_lines l, jsonb_array_elements(l.pricing_breakdown) p where l.rental_id = r.id and p->>'tier' = 'month')
     order by r.id`);
  let billed = 0, failed = 0;
  for (const row of due) {
    let userId = row.created_by == null ? null : Number(row.created_by);
    if (userId == null) {
      const [u] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${businessId} order by id limit 1`);
      userId = u ? Number(u.id) : null;
    }
    const session = userId == null ? null : await jobSession(tx, businessId, userId, Number(row.location_id));
    if (!session) { failed++; continue; }
    try {
      await tx.transaction(async (sp) => {
        const [r] = await sp.select().from(s.rentalOrders).where(and(eq(s.rentalOrders.id, Number(row.id)), eq(s.rentalOrders.businessId, businessId))).for("update");
        if (!r || r.status !== "out") return;
        const upTo = monthlyBillDue(r, now);
        if (!upTo) return;
        await interimBillTx(sp, session, { id: r.id, upTo, useAdvance: true, payments: [] }, { auto: true });
        billed++;
      });
    } catch (e) {
      failed++;
      console.error("rental monthly bill", { businessId, rentalId: Number(row.id), error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { billed, failed };
}

// ───────────────────────────── public quote (/r/[token]) ─────────────────────────────
export const QUOTE_TOKEN_RE = /^(\d+-)?[A-Za-z0-9_-]{22}$/;

export type PublicRental = {
  businessId: number; businessName: string; currencySymbol: string; timeZone: string; countryId: number | null; locationId: number;
  rentNo: string; status: string; customer: string; startAt: string; endAt: string;
  lines: Array<{ name: string; qty: string; label: string; rent: string; insurance: string; deposit: string; insuranceTerms: string | null }>;
  addons: Array<{ name: string; qty: string; amount: string }>;
  totals: ReturnType<typeof totalsOf> & { tax: string }; billTotal: string | null; billed: string; depositRequired: string;
  /** money received towards the total (bills and advance), what is left to pay, deposit held now */ paid: string; balance: string; depositHeld: string;
  terms: string; insuranceTerms: string; graceMinutes: number; acceptedAt: string | null; acceptedName: string | null; canAccept: boolean;
};

/**
 * What the customer's quote / agreement link shows. Column by column on purpose: no serial numbers, notes, costs,
 * staff or other rentals. Null for an unknown / malformed token or a cancelled rental.
 */
export async function publicRentalTx(db: Tx, token: string): Promise<PublicRental | null> {
  if (!QUOTE_TOKEN_RE.test(token)) return null;
  const [r] = await db.select().from(s.rentalOrders).where(eq(s.rentalOrders.publicToken, token));
  if (!r || r.status === "cancelled") return null;
  const [b] = await db.select({ name: s.businesses.name, sym: s.businesses.currencySymbol, tz: s.businesses.timeZone, countryId: s.businesses.countryId, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, r.businessId));
  const [c] = await db.select({ name: s.contacts.displayName }).from(s.contacts).where(and(eq(s.contacts.id, r.contactId), eq(s.contacts.businessId, r.businessId)));
  const lines = await linesOf(db, r.id);
  const addons = await addonsOf(db, r.id);
  const prods = await products(db, r.businessId, lines.map((l) => l.productId));
  const fullLines = lines.map((l) => ({ ...l, billedRent: "0", billedInsurance: "0" }));
  // tax included, as the bill will charge it (rates may be set without tax)
  const taxed = await previewTotals(db, r.businessId, r, await buildBill(db, r.businessId, r, fullLines, addons, 0));
  const totals = { ...totalsOf(r, fullLines, addons), discount: taxed.discount, total: taxed.total, tax: taxed.tax };
  let billTotal: string | null = null;
  if (r.saleDocumentId) {
    const [d] = await db.select({ total: s.documents.grandTotal, status: s.documents.status }).from(s.documents).where(eq(s.documents.id, r.saleDocumentId));
    if (d && d.status !== "cancelled") billTotal = new Decimal(d.total).toFixed(2);
  }
  const [ib] = await db.execute<{ t: string }>(sql`select coalesce(sum(amount), 0)::text t from rental_interim_bills where rental_id = ${r.id}`);
  const cfg = rentalSettings(b?.settings);
  const m = await moneyOf(db, r.businessId, r);
  const final = m.bill?.status === "final";
  const [ibPaid] = await db.execute<{ t: string }>(sql`select coalesce(sum(d.paid_total), 0)::text t from rental_interim_bills ib join documents d on d.id = ib.document_id where ib.rental_id = ${r.id} and d.status = 'final'`);
  const whole = billTotal != null && r.status !== "draft" ? new Decimal(billTotal).plus(ib?.t ?? 0) : new Decimal(totals.total);
  const paid = new Decimal(ibPaid?.t ?? 0).plus(final ? m.bill!.paid : m.advanceLeft);
  return {
    paid: paid.toFixed(2), balance: Decimal.max(whole.minus(paid), 0).toFixed(2), depositHeld: m.held,
    businessId: r.businessId, businessName: b?.name ?? "", currencySymbol: b?.sym ?? "₹", timeZone: b?.tz ?? "Asia/Kolkata", countryId: b?.countryId ?? null, locationId: r.locationId,
    rentNo: r.rentNo, status: r.status, customer: (c?.name ?? "").split(/\s+/)[0] ?? "", startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(),
    lines: lines.map((l) => ({ name: prods.get(l.productId)?.name ?? "Item", qty: new Decimal(l.qty).toString(), label: coverLabel(l.pricingBreakdown), rent: new Decimal(l.rentAmount).toFixed(2), insurance: new Decimal(l.insuranceAmount).toFixed(2), deposit: new Decimal(l.depositAmount).toFixed(2), insuranceTerms: l.insurance && !r.insuranceTerms ? l.insuranceTerms ?? null : null })),
    addons: addons.map((a) => ({ name: a.name, qty: new Decimal(a.qty).toString(), amount: new Decimal(a.amount).toFixed(2) })),
    totals, billTotal, billed: new Decimal(ib?.t ?? 0).toFixed(2), depositRequired: new Decimal(r.depositRequired).toFixed(2),
    // terms written for this one rental replace the items' / shop's (same rule as the agreement print)
    terms: cfg.terms, insuranceTerms: r.insuranceTerms || cfg.insuranceTerms, graceMinutes: cfg.graceMinutes,
    acceptedAt: r.quoteAcceptedAt?.toISOString() ?? null, acceptedName: r.quoteAcceptedName ?? null,
    canAccept: r.status === "draft" && !r.quoteAcceptedAt && r.startAt.getTime() > Date.now(),
  };
}

export const acceptQuoteSchema = z.object({ token: z.string().regex(QUOTE_TOKEN_RE), name: z.string().trim().min(2, "Type your name").max(80) });

/**
 * The customer accepts a quote on the public page. Safe by design: it only records who accepted and when (nothing is
 * booked, priced or charged — staff still Confirm, which checks availability). Only a quote whose start is still ahead.
 */
export async function acceptQuoteTx(tx: Tx, input: z.infer<typeof acceptQuoteSchema>) {
  const [r] = await tx.select().from(s.rentalOrders).where(eq(s.rentalOrders.publicToken, input.token)).for("update");
  if (!r || r.status === "cancelled") throw new AppError("This quote link is not valid any more");
  if (r.quoteAcceptedAt) return { id: r.id, already: true };
  if (r.status !== "draft") throw new AppError("This rental is already booked");
  if (r.startAt.getTime() <= Date.now()) throw new AppError("This quote has expired — please ask the shop for a new one");
  const now = new Date();
  await tx.update(s.rentalOrders).set({ quoteAcceptedAt: now, quoteAcceptedName: input.name, updatedAt: now }).where(eq(s.rentalOrders.id, r.id));
  await tx.insert(s.rentalEvents).values({ businessId: r.businessId, rentalId: r.id, event: "quote_accepted", note: `Accepted online by ${input.name}`, userId: null, at: now });
  return { id: r.id, already: false };
}

/** Units of an item at the fleet free for the rest of a booking (the Swap modal's list). */
export async function swapCandidatesTx(db: Tx, session: Session, rentalId: number, bookingId: number) {
  const bid = session.business!.id;
  const [b] = await db.execute<{ product_id: number; end_at: string; start_at: string; status: string; location_id: number }>(sql`
    select b.product_id::int, b.end_at::text, b.start_at::text, b.status, r.location_id::int from rental_bookings b join rental_orders r on r.id = b.rental_id
     where b.id = ${bookingId} and b.rental_id = ${rentalId} and b.business_id = ${bid}`);
  if (!b) return [];
  const start = b.status === "out" ? new Date() : new Date(b.start_at), end = new Date(b.end_at);
  if (!(end > start)) return [];
  const { freeUnits } = await import("./rental-availability");
  const rows = await freeUnits(db, { businessId: bid, productIds: [Number(b.product_id)], locationId: Number(b.location_id), start, end, excludeRentalId: null });
  return rows.filter((u) => u.free).map((u) => ({ id: Number(u.id), serial: u.serial_number }));
}

/** Rental lines still on rent, for the per-line Extend list. */
export async function liveLineIds(tx: Tx, rentalId: number) {
  const rows = await tx.select({ id: s.rentalBookings.rentalLineId }).from(s.rentalBookings).where(and(eq(s.rentalBookings.rentalId, rentalId), inArray(s.rentalBookings.status, ["held", "out"])));
  return [...new Set(rows.map((r) => r.id))];
}

export type SwapImpact = { bookingId: number; rentalId: number; rentNo: string; customer: string; mobile: string | null; startAt: string; endAt: string };
/**
 * Bookings of a unit on other rentals that have not gone out yet (held, ending after now): when the unit is marked
 * damaged or sent to maintenance at a swap, these have no unit — staff swap or re-plan them.
 */
export async function swapImpactTx(db: Tx, session: Session, rentalId: number, serialId: number): Promise<SwapImpact[]> {
  const rows = await db.execute<{ id: number; rental_id: number; rent_no: string; customer: string; mobile: string | null; start_at: string; end_at: string }>(sql`
    select b.id::int, r.id::int rental_id, r.rent_no, c.display_name customer, c.mobile, b.start_at::text, b.end_at::text
      from rental_bookings b join rental_orders r on r.id = b.rental_id join contacts c on c.id = r.contact_id
     where b.business_id = ${session.business!.id} and b.serial_id = ${serialId} and b.status = 'held' and b.rental_id <> ${rentalId} and b.end_at > now()
     order by b.start_at`);
  return rows.map((x) => ({ bookingId: Number(x.id), rentalId: Number(x.rental_id), rentNo: x.rent_no, customer: x.customer, mobile: x.mobile, startAt: new Date(x.start_at).toISOString(), endAt: new Date(x.end_at).toISOString() }));
}
/** The same list for the Swap modal, by the booking being swapped. */
export async function swapImpactForBookingTx(db: Tx, session: Session, rentalId: number, bookingId: number) {
  const [b] = await db.select({ serialId: s.rentalBookings.serialId }).from(s.rentalBookings).where(and(eq(s.rentalBookings.id, bookingId), eq(s.rentalBookings.rentalId, rentalId), eq(s.rentalBookings.businessId, session.business!.id)));
  return b?.serialId ? swapImpactTx(db, session, rentalId, b.serialId) : [];
}
