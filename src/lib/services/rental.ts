import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { nextNumber } from "./numbering";
import { issueStock, lotsForLine, type Tx } from "./stock";
import { saleSchema, saveSaleTx, paymentMethodsFor, postPayments, paymentSchema } from "./sale-post";
import { refreshPaid } from "./documents";
import { openRegisterFor } from "./register";
import { advancesFor, applyDeposits, depositsHeld, newPublicToken, refundDeposits, serviceProduct, takeMoney } from "./shop-common";
import { assertBulkFree, assertUnitFree, pickFreeUnit } from "./rental-availability";
import { countAttachments, hasSignature } from "./attachments";
import { addonUnitPrice, coverLabel, lateFee, quoteLine, quoteRental, type Rate } from "./rental-pricing";

/**
 * Rental (modules/rental.md, docs/25 M3) — transaction functions. Each takes the caller's transaction and the session;
 * the server actions in app/(app)/rentals/actions.ts are thin wrappers. Money in decimal.js; prices from the server
 * only (rental-pricing.ts); availability checked under row locks (rental-availability.ts).
 *
 * Statuses: draft (quote) → confirmed (bookings held, draft bill) → out (handed over) → returned → closed; cancelled
 * from draft / confirmed / out (out: units must be taken back first). Every step writes a rental_events row.
 * The rental bill is a draft `sale` (sub_type rental) on the "Rental charges" service product — it moves no stock.
 */

// ───────────────────────────── settings ─────────────────────────────
/** autoMonthlyBill: the hourly `rental_daily` job raises an interim bill each month a monthly-rate rental stays out (default on). */
export type RentalSettings = { graceMinutes: number; earlyReturn: "full" | "requote"; idProofRequired: boolean; terms: string; cancellationFee: number; insuranceTerms: string; autoMonthlyBill: boolean; signatureAtHandover: boolean };
export const DEFAULT_TERMS = "The items stay the property of the shop. Return them on time and in the same condition. Late returns are charged at the rental rates. Damage or loss is charged and may be taken from the deposit. The deposit is refunded on return after inspection.";
export function rentalSettings(settings: unknown): RentalSettings {
  const r = ((settings as Record<string, unknown> | null)?.rental ?? {}) as Partial<RentalSettings>;
  return {
    graceMinutes: Number.isFinite(Number(r.graceMinutes)) ? Math.max(0, Number(r.graceMinutes)) : 30,
    earlyReturn: r.earlyReturn === "requote" ? "requote" : "full",
    idProofRequired: r.idProofRequired === true,
    insuranceTerms: typeof r.insuranceTerms === "string" ? r.insuranceTerms : "",
    terms: typeof r.terms === "string" && r.terms.trim() ? r.terms : DEFAULT_TERMS,
    cancellationFee: Number(r.cancellationFee) > 0 ? Number(r.cancellationFee) : 0,
    autoMonthlyBill: r.autoMonthlyBill !== false,
    signatureAtHandover: r.signatureAtHandover === true,
  };
}

// ───────────────────────────── input schemas ─────────────────────────────
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const optMoney = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable());
const num = z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0));
const text = z.preprocess((v) => (v === "" ? null : v), z.string().trim().nullable()).default(null);

export const rentalLineSchema = z.object({
  productId: z.coerce.number().int(),
  qty: z.coerce.number().positive("Qty must be more than 0"),
  serialId: optInt.default(null),
  insurance: z.boolean().default(false),
  /** null = the product's default deposit × qty */
  depositAmount: optMoney.default(null),
  /** a typed rent for the line (needs rental.edit_price and a reason); null = the server's price */
  priceOverride: optMoney.default(null),
  overrideReason: text,
});
/** An add-on picked on the New rental screen: a defined one, or a one-off extra typed there (needs rental.edit_price). */
export const pickAddonSchema = z.object({
  addonId: optInt.default(null),
  name: text,
  price: optMoney.default(null),
  /** the rented item it goes with (tax and tier come from it); null = its own item, else the whole rental */
  productId: optInt.default(null),
  qty: z.coerce.number().positive("Qty must be more than 0").default(1),
});
export const deliverySchema = z.object({ required: z.boolean().default(false), address: text, charge: num.default(0), pickupCharge: num.default(0) });
export const saveRentalSchema = z.object({
  id: optInt.default(null),
  contactId: z.coerce.number({ message: "Pick a customer" }).int(),
  locationId: z.coerce.number({ message: "Pick the rental fleet location" }).int(),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  lines: z.array(rentalLineSchema).min(1, "Add at least one item"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null),
  discountValue: num.default(0),
  delivery: deliverySchema.default({ required: false, address: null, charge: 0, pickupCharge: 0 }),
  notes: text,
  /** add-ons taken when the rental is made (later ones go through the rental page's Add-ons card) */
  addons: z.array(pickAddonSchema).default([]),
});
export type SaveRentalInput = z.infer<typeof saveRentalSchema>;
export const quoteSchema = saveRentalSchema.extend({ contactId: optInt.default(null) });
export type QuoteInput = z.infer<typeof quoteSchema>;

const moneyIn = z.object({ paymentMethodId: z.coerce.number().int(), accountId: optInt.default(null), amount: z.coerce.number().positive("Amount must be more than 0"), referenceNo: text });
export const handOverSchema = z.object({ id: z.coerce.number().int(), deposit: moneyIn.nullable().default(null), advance: moneyIn.nullable().default(null), note: text });
export const collectSchema = z.object({ id: z.coerce.number().int(), kind: z.enum(["deposit", "advance"]), money: moneyIn });
/** `lineIds` empty = every item still on rent moves to the new end; otherwise only those lines (per-line extend). */
export const extendSchema = z.object({ id: z.coerce.number().int(), endAt: z.coerce.date(), lineIds: z.array(z.coerce.number().int()).default([]) });
export const takeBackSchema = z.object({
  id: z.coerce.number().int(),
  items: z.array(z.object({
    bookingId: z.coerce.number().int(),
    returnedAt: z.coerce.date().nullable().default(null),
    condition: z.enum(["good", "damaged", "lost"]).default("good"),
    damageCharge: num.default(0),
    waiveLateFee: z.boolean().default(false),
    waiveReason: text,
    /** bulk: how many come back now (a partial return — the rest stay out on the rental); null = all of it */
    qty: optMoney.default(null),
    /** bulk: how many of what comes back are damaged / lost (written off); null = all of it when the condition isn't good */
    badQty: optMoney.default(null),
    note: text,
  })).min(1, "Tick at least one item"),
  /** add-ons checklist: what came back, and a charge for missing / damaged ones */
  addons: z.array(z.object({ id: z.coerce.number().int(), qtyReturned: num.default(0), condition: z.enum(["good", "damaged", "missing"]).default("good"), charge: num.default(0) })).default([]),
});
export const settleSchema = z.object({
  id: z.coerce.number().int(),
  useDeposit: z.boolean().default(false),
  payments: z.array(paymentSchema).default([]),
  refund: z.object({ paymentMethodId: z.coerce.number().int(), accountId: optInt.default(null) }).nullable().default(null),
});
export const cancelSchema = z.object({ id: z.coerce.number().int(), reason: z.string().trim().min(1, "Say why"), fee: num.default(0) });
export const ratesSchema = z.object({
  productId: z.coerce.number().int(),
  isRentable: z.boolean(),
  tracking: z.enum(["unit", "bulk"]).default("bulk"),
  deposit: optMoney.default(null),
  rates: z.array(z.object({ tier: z.enum(["hour", "half_day", "day", "week", "fortnight", "month"]), price: optMoney.default(null), insurancePrice: optMoney.default(null) })).default([]),
});
export const settingsSchema = z.object({
  fleetLocationIds: z.array(z.coerce.number().int()).default([]),
  graceMinutes: z.coerce.number().int().min(0).max(24 * 60).default(30),
  idProofRequired: z.boolean().default(false),
  earlyReturn: z.enum(["full", "requote"]).default("full"),
  terms: z.string().trim().max(5000).default(""),
  insuranceTerms: z.string().trim().max(5000).default(""),
  cancellationFee: num.default(0),
  autoMonthlyBill: z.boolean().default(true),
  signatureAtHandover: z.boolean().default(false),
});

// ───────────────────────────── shared pieces ─────────────────────────────
export const TIER_HOURS = s.RENTAL_TIERS as Record<string, number>;
export type Rental = typeof s.rentalOrders.$inferSelect;
export type Prod = { id: number; name: string; isRentable: boolean; tracking: "unit" | "bulk"; deposit: string; enableSerialNumbers: boolean; taxCategoryId: number | null };

export async function event(tx: Tx, session: Session, rentalId: number, ev: string, note?: string | null, amount?: Decimal.Value | null) {
  await tx.insert(s.rentalEvents).values({ businessId: session.business!.id, rentalId, event: ev, note: note ?? null, amount: amount == null ? null : new Decimal(amount).toFixed(4), userId: session.user.id });
}

export async function lockRental(tx: Tx, session: Session, id: number): Promise<Rental> {
  const [r] = await tx.select().from(s.rentalOrders).where(and(eq(s.rentalOrders.id, id), eq(s.rentalOrders.businessId, session.business!.id))).for("update");
  if (!r) throw new AppError("Rental not found");
  if (!can(session, "rental.view_all") && r.createdBy !== session.user.id) throw new AppError("Rental not found");
  return r;
}

export async function products(tx: Tx, bid: number, ids: number[]): Promise<Map<number, Prod>> {
  if (!ids.length) return new Map();
  const rows = await tx.select({ id: s.products.id, name: s.products.name, isRentable: s.products.isRentable, tracking: s.products.rentalTracking, deposit: s.products.rentalDeposit, enableSerialNumbers: s.products.enableSerialNumbers, taxCategoryId: s.products.taxCategoryId })
    .from(s.products).where(and(eq(s.products.businessId, bid), inArray(s.products.id, [...new Set(ids)]), isNull(s.products.deletedAt)));
  return new Map(rows.map((r) => [r.id, { ...r, tracking: r.tracking === "unit" ? "unit" : "bulk", deposit: r.deposit ?? "0" }]));
}

export async function ratesFor(tx: Tx, bid: number, ids: number[]): Promise<Map<number, Rate[]>> {
  const m = new Map<number, Rate[]>();
  if (!ids.length) return m;
  const rows = await tx.select().from(s.rentalRates).where(and(eq(s.rentalRates.businessId, bid), inArray(s.rentalRates.productId, [...new Set(ids)]), eq(s.rentalRates.isActive, true)));
  for (const r of rows) (m.get(r.productId) ?? m.set(r.productId, []).get(r.productId)!).push({ tier: r.tier, hours: r.hours, price: r.price, insurancePrice: r.insurancePrice });
  return m;
}

export async function assertFleet(tx: Tx, session: Session, locationId: number) {
  const bid = session.business!.id;
  const [l] = await tx.select({ id: s.locations.id, fleet: s.locations.isRentalFleet }).from(s.locations).where(and(eq(s.locations.id, locationId), eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)));
  if (!l) throw new AppError("Unknown location", "locationId");
  if (!l.fleet) throw new AppError("That location is not a rental fleet — set one in Settings › Rental", "locationId");
  if (!can(session, "location.access_all") && !session.locationIds.includes(locationId)) throw new AppError("No access to this location", "locationId");
}

export type PricedLine = { productId: number; name: string; tracking: "unit" | "bulk"; qty: Decimal; serialId: number | null; insurance: boolean; deposit: Decimal; priceOverride: string | null; overrideReason: string | null; hours: number; label: string; breakdown: s.RentalBreakdown; rent: string; computedRent: string; insuranceAmount: string };

/**
 * Validate and price the lines of a rental (or a quote) from the products' own rates. Unit-tracked lines are one unit
 * each (a qty of 3 without units picked becomes three lines). Overrides need rental.edit_price and a reason.
 */
export async function priceLines(tx: Tx, session: Session, input: Pick<SaveRentalInput, "lines" | "startAt" | "endAt">, opts: { checkOverride: boolean }): Promise<PricedLine[]> {
  const bid = session.business!.id;
  const grace = rentalSettings(session.business!.settings).graceMinutes;
  if (!(input.endAt.getTime() > input.startAt.getTime())) throw new AppError("The end must be after the start", "endAt");
  const ids = input.lines.map((l) => l.productId);
  const [prods, rates] = await Promise.all([products(tx, bid, ids), ratesFor(tx, bid, ids)]);
  const out: PricedLine[] = [];
  const seen = new Set<number>();
  for (const l of input.lines) {
    const p = prods.get(l.productId);
    if (!p) throw new AppError("Unknown product", "lines");
    if (!p.isRentable) throw new AppError(`${p.name} is not set up for rent — Rental items & rates`, "lines");
    const r = rates.get(p.id) ?? [];
    if (!r.length) throw new AppError(`${p.name} has no rental rates yet`, "lines");
    if (l.priceOverride != null && opts.checkOverride) {
      if (!can(session, "rental.edit_price")) throw new AppError("Changing the rental price needs permission: rental.edit_price", "lines");
      if (!l.overrideReason) throw new AppError(`${p.name}: say why the price was changed`, "lines");
    }
    const units = p.tracking === "unit" ? (l.serialId ? [l.serialId] : Array.from({ length: Math.max(1, Math.round(l.qty)) }, () => null)) : [null];
    if (p.tracking === "unit" && l.serialId && l.qty !== 1) throw new AppError(`${p.name}: one unit per line`, "lines");
    if (p.tracking === "unit" && !Number.isInteger(l.qty)) throw new AppError(`${p.name}: whole units only`, "lines");
    for (const serialId of units) {
      if (serialId) {
        if (seen.has(serialId)) throw new AppError(`${p.name}: the same unit is on two lines`, "lines");
        seen.add(serialId);
        const [u] = await tx.select({ id: s.productSerials.id }).from(s.productSerials).where(and(eq(s.productSerials.id, serialId), eq(s.productSerials.businessId, bid), eq(s.productSerials.productId, p.id)));
        if (!u) throw new AppError(`${p.name}: unknown unit`, "lines");
      }
      const qty = new Decimal(p.tracking === "unit" ? 1 : l.qty);
      // an override on a split unit line is shared out per unit
      const override = l.priceOverride != null ? new Decimal(l.priceOverride).div(units.length).toDecimalPlaces(2).toFixed(2) : null;
      const q = quoteLine({ rates: r, start: input.startAt, end: input.endAt, qty, insurance: l.insurance, graceMinutes: grace, priceOverride: override });
      const deposit = l.depositAmount != null ? new Decimal(l.depositAmount).div(units.length).toDecimalPlaces(2) : new Decimal(p.deposit).mul(qty);
      out.push({
        productId: p.id, name: p.name, tracking: p.tracking, qty, serialId, insurance: l.insurance, deposit, priceOverride: override, overrideReason: override ? l.overrideReason : null,
        hours: q.hours, label: q.label, breakdown: q.parts.map((x) => ({ tier: x.tier, hours: x.hours, units: x.units, unitPrice: x.unitPrice, amount: x.amount })),
        rent: q.rent, computedRent: q.computedRent, insuranceAmount: q.insurance,
      });
    }
  }
  return out;
}

const deliveryOf = (r: Pick<Rental, "delivery">) => ({ required: !!r.delivery?.required, address: r.delivery?.address ?? null, charge: Number(r.delivery?.charge ?? 0), pickupCharge: Number(r.delivery?.pickupCharge ?? 0) });

type Addon = typeof s.rentalOrderAddons.$inferSelect;
/**
 * Rental totals from its stored lines and add-ons (the figures the bill is built from). Rent / insurance already billed
 * on interim bills are left out, so this is what the (draft) final bill carries.
 */
export function totalsOf(r: Rental, lines: Array<typeof s.rentalLines.$inferSelect>, addons: Array<Pick<Addon, "amount" | "charge">> = []) {
  const d = deliveryOf(r);
  return quoteRental({
    lines: lines.map((l) => ({ rent: Decimal.max(new Decimal(l.rentAmount).minus(l.billedRent ?? 0), 0), insurance: Decimal.max(new Decimal(l.insuranceAmount).minus(l.billedInsurance ?? 0), 0), lateFee: l.lateFee, damage: l.damageCharge, deposit: l.depositAmount })),
    discountType: (r.discountType as "fixed" | "percentage" | null) ?? null, discountValue: r.discountValue,
    deliveryCharge: d.required ? d.charge : 0, pickupCharge: d.required ? d.pickupCharge : 0,
    addons: addons.reduce((a, x) => a.plus(x.amount).plus(x.charge), new Decimal(0)),
  });
}

export async function addonsOf(tx: Tx, rentalId: number) {
  return tx.select().from(s.rentalOrderAddons).where(eq(s.rentalOrderAddons.rentalId, rentalId)).orderBy(s.rentalOrderAddons.id);
}

export async function linesOf(tx: Tx, rentalId: number) {
  return tx.select().from(s.rentalLines).where(eq(s.rentalLines.rentalId, rentalId)).orderBy(s.rentalLines.id);
}

/** Price the stored lines again from today's rates and the rental's dates (overrides kept). */
export async function requote(tx: Tx, session: Session, r: Rental) {
  const lines = await linesOf(tx, r.id);
  const bid = session.business!.id;
  const grace = rentalSettings(session.business!.settings).graceMinutes;
  const rates = await ratesFor(tx, bid, lines.map((l) => l.productId));
  const prods = await products(tx, bid, lines.map((l) => l.productId));
  for (const l of lines) {
    const rs = rates.get(l.productId) ?? [];
    if (!rs.length) throw new AppError(`${prods.get(l.productId)?.name ?? "An item"} has no rental rates`);
    const q = quoteLine({ rates: rs, start: l.startAt, end: l.endAt, qty: l.qty, insurance: l.insurance, graceMinutes: grace, priceOverride: l.priceOverride });
    await tx.update(s.rentalLines).set({
      pricingBreakdown: q.parts.map((x) => ({ tier: x.tier, hours: x.hours, units: x.units, unitPrice: x.unitPrice, amount: x.amount })),
      rentAmount: q.rent, insuranceAmount: q.insurance,
    }).where(eq(s.rentalLines.id, l.id));
  }
  await repriceAddons(tx, r.id);
}

/** Tier-priced add-ons follow the dates: the longest tier of the item they go with (or of the whole rental). */
export async function repriceAddons(tx: Tx, rentalId: number) {
  const addons = await addonsOf(tx, rentalId);
  if (!addons.some((a) => a.pricing === "tier" && a.addonId)) return;
  const lines = await linesOf(tx, rentalId);
  const defs = await tx.select().from(s.rentalAddons).where(inArray(s.rentalAddons.id, addons.map((a) => a.addonId).filter((v): v is number => v != null)));
  const def = new Map(defs.map((d) => [d.id, d]));
  for (const a of addons) {
    const d = a.addonId ? def.get(a.addonId) : null;
    if (a.pricing !== "tier" || !d) continue;
    const unit = addonUnitPrice(d, partsFor(lines, a.productId), TIER_HOURS);
    await tx.update(s.rentalOrderAddons).set({ unitPrice: unit, amount: new Decimal(unit).mul(a.qty).toFixed(2) }).where(eq(s.rentalOrderAddons.id, a.id));
  }
}
/** The breakdown an add-on is priced on: the longest line of its item, else the longest line of the rental. */
export function partsFor(lines: Array<{ productId: number; pricingBreakdown: s.RentalBreakdown }>, productId: number | null) {
  const pool = productId ? lines.filter((l) => l.productId === productId) : [];
  const from = pool.length ? pool : lines;
  const hrs = (b: s.RentalBreakdown) => b.reduce((x, p) => x + p.hours * p.units, 0);
  return from.reduce<s.RentalBreakdown>((a, l) => (hrs(l.pricingBreakdown) > hrs(a) ? l.pricingBreakdown : a), []);
}

/**
 * Price one add-on for a rental from the server's own figures: a defined add-on (it must go with an item on the
 * rental, if it names one; per-tier ones on the longest tier of that item), or a typed one-off (rental.edit_price).
 */
export async function addonRowFor(tx: Tx, session: Session, lines: Array<{ productId: number; pricingBreakdown: s.RentalBreakdown }>, input: z.infer<typeof pickAddonSchema>) {
  const bid = session.business!.id;
  let productId = input.productId;
  if (productId && !lines.some((l) => l.productId === productId)) throw new AppError("That item is not on this rental", "productId");
  if (input.addonId) {
    const [a] = await tx.select().from(s.rentalAddons).where(and(eq(s.rentalAddons.id, input.addonId), eq(s.rentalAddons.businessId, bid)));
    if (!a || !a.isActive) throw new AppError("Unknown add-on", "addonId");
    if (a.productId && !lines.some((l) => l.productId === a.productId)) throw new AppError(`${a.name} goes with an item that is not on this rental`, "addonId");
    productId = productId ?? a.productId;
    return { addonId: a.id as number | null, name: a.name, pricing: a.pricing, unitPrice: addonUnitPrice(a, partsFor(lines, productId), TIER_HOURS), productId };
  }
  if (!input.name) throw new AppError("Name the extra", "name");
  if (input.price == null) throw new AppError("Give the price", "price");
  if (input.price > 0 && !can(session, "rental.edit_price")) throw new AppError("A typed price needs permission: rental.edit_price", "price");
  return { addonId: null as number | null, name: input.name, pricing: "flat", unitPrice: new Decimal(input.price).toFixed(2), productId };
}

/** Hold every line for the rental's dates: unit lines lock and check their unit (one is picked if none), bulk lines their fleet qty. */
async function createBookings(tx: Tx, session: Session, r: Rental) {
  const bid = session.business!.id;
  const lines = await linesOf(tx, r.id);
  const prods = await products(tx, bid, lines.map((l) => l.productId));
  const used: number[] = [];
  const bulk = new Map<number, Decimal>();
  for (const l of lines) {
    const p = prods.get(l.productId)!;
    if (p.tracking === "unit") {
      let serialId = l.serialId;
      if (!serialId) {
        serialId = await pickFreeUnit(tx, { businessId: bid, productId: p.id, locationId: r.locationId, start: l.startAt, end: l.endAt, skip: used, excludeRentalId: r.id });
        if (!serialId) throw new AppError(`${p.name}: no free unit at the fleet for those dates`);
        await tx.update(s.rentalLines).set({ serialId }).where(eq(s.rentalLines.id, l.id));
      }
      used.push(serialId);
      await assertUnitFree(tx, { businessId: bid, serialId, productId: p.id, locationId: r.locationId, start: l.startAt, end: l.endAt, excludeRentalId: r.id });
      await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: l.id, productId: p.id, serialId, qty: "1", startAt: l.startAt, endAt: l.endAt, status: "held" });
    } else {
      bulk.set(p.id, (bulk.get(p.id) ?? new Decimal(0)).plus(l.qty));
    }
  }
  for (const [productId, qty] of bulk) {
    await assertBulkFree(tx, { businessId: bid, productId, locationId: r.locationId, start: r.startAt, end: r.endAt, qty, name: prods.get(productId)!.name, excludeRentalId: r.id });
  }
  for (const l of lines) if (prods.get(l.productId)!.tracking === "bulk") {
    await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: l.id, productId: l.productId, serialId: null, qty: l.qty, startAt: l.startAt, endAt: l.endAt, status: "held" });
  }
}

/**
 * The bill's lines from the rental: rent and insurance (less what interim bills already charged), late fees, damage,
 * add-ons, delivery, pickup. The order discount goes on the bill header (a fixed amount = the rental's discount), so
 * line prices stay the real rates and the invoice shows the discount.
 */
export async function billLines(tx: Tx, session: Session, r: Rental, overrideLines?: Array<{ description: string; amount: string }>) {
  const bid = session.business!.id;
  const svc = await serviceProduct(tx, bid, "rental_charge");
  // rent, insurance, late fee and damage are taxed like the item rented (its own tax category, prices tax-inclusive);
  // delivery / pickup lines carry no tax of their own
  const line = (description: string, amount: Decimal.Value, taxCategoryId: number | null = null, quantity = 1) => ({ variationId: svc.variationId, quantity, unitPrice: Number(new Decimal(amount).toFixed(2)), priceMode: "inclusive" as const, taxCategoryId, description });
  if (overrideLines) return { lines: overrideLines.map((l) => line(l.description, l.amount)), discount: 0 };
  const lines = await linesOf(tx, r.id);
  const addons = await addonsOf(tx, r.id);
  const t = totalsOf(r, lines, addons);
  const names = await products(tx, bid, [...lines.map((l) => l.productId), ...addons.map((a) => a.productId).filter((v): v is number => v != null)]);
  const serialIds = lines.map((l) => l.serialId).filter((v): v is number => v != null);
  const serials = serialIds.length ? await tx.select({ id: s.productSerials.id, n: s.productSerials.serialNumber }).from(s.productSerials).where(and(eq(s.productSerials.businessId, bid), inArray(s.productSerials.id, serialIds))) : [];
  const sn = new Map(serials.map((x) => [x.id, x.n]));
  const out: ReturnType<typeof line>[] = [];
  for (const l of lines) {
    const name = `${names.get(l.productId)?.name ?? "Item"}${l.serialId && sn.get(l.serialId) ? ` (${sn.get(l.serialId)})` : ""}${new Decimal(l.qty).gt(1) ? ` × ${new Decimal(l.qty).toString()}` : ""}`;
    const tax = names.get(l.productId)?.taxCategoryId ?? null;
    const rent = Decimal.max(new Decimal(l.rentAmount).minus(l.billedRent ?? 0), 0), ins = Decimal.max(new Decimal(l.insuranceAmount).minus(l.billedInsurance ?? 0), 0);
    const billed = new Decimal(l.billedRent ?? 0).gt(0);
    if (rent.gt(0) || !billed) out.push(line(`${name} — ${coverLabel(l.pricingBreakdown)}${billed ? " (rest of the period)" : ""}`, rent, tax));
    if (ins.gt(0)) out.push(line(`Insurance — ${name}`, ins, tax));
    if (new Decimal(l.lateFee).gt(0)) out.push(line(`Late fee — ${name}`, l.lateFee, tax));
    if (new Decimal(l.damageCharge).gt(0)) out.push(line(`Damage / loss — ${name}`, l.damageCharge, tax));
  }
  for (const a of addons) {
    const tax = a.productId ? names.get(a.productId)?.taxCategoryId ?? null : null;
    const q = new Decimal(a.qty);
    if (new Decimal(a.amount).gt(0)) out.push(line(`Add-on — ${a.name}${q.gt(1) ? ` × ${q.toString()}` : ""}`, a.amount, tax));
    if (new Decimal(a.charge).gt(0)) out.push(line(`${a.returnCondition === "missing" ? "Missing" : "Damaged"} add-on — ${a.name}`, a.charge, tax));
  }
  if (new Decimal(t.delivery).gt(0)) out.push(line("Delivery", t.delivery));
  if (new Decimal(t.pickup).gt(0)) out.push(line("Return pickup", t.pickup));
  if (!out.length) out.push(line(`Rental ${r.rentNo}`, 0));
  return { lines: out, discount: Number(t.discount) };
}

/** Sum of a bill's lines less its header discount (what saveSaleTx will total, before rounding). */
export const billTotal = (b: { lines: Array<{ unitPrice: number; quantity: number }>; discount: number }) =>
  b.lines.reduce((a, l) => a.plus(new Decimal(l.unitPrice).mul(l.quantity)), new Decimal(0)).minus(b.discount);
const discountOf = (b: { discount: number }) => (b.discount > 0 ? { discountType: "fixed" as const, discountValue: b.discount } : { discountType: null, discountValue: 0 });

/** Create / update the draft rental bill so it always matches the rental. */
export async function syncBill(tx: Tx, session: Session, r: Rental) {
  if (r.saleDocumentId) {
    const [d] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.businessId, session.business!.id)));
    if (d && d.status !== "draft") throw new AppError("The rental bill is already final — it cannot change now");
  }
  const b = await billLines(tx, session, r);
  const res = await saveSaleTx(tx, session, saleSchema.parse({
    id: r.saleDocumentId ?? null, status: "draft", subType: "rental", contactId: r.contactId, locationId: r.locationId,
    referenceNo: r.rentNo, notes: `Rental ${r.rentNo}`, lines: b.lines, ...discountOf(b),
  }));
  if (!r.saleDocumentId) await tx.update(s.rentalOrders).set({ saleDocumentId: res.id }).where(eq(s.rentalOrders.id, r.id));
  return res;
}

export async function assertCustomer(tx: Tx, bid: number, contactId: number) {
  const [c] = await tx.select({ id: s.contacts.id, kind: s.contacts.kind, isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
  if (!c || c.kind === "supplier") throw new AppError("Pick a customer", "contactId");
  if (c.isDefault) throw new AppError("Rentals need a named customer, not walk-in", "contactId");
}

// ───────────────────────────── quote / save ─────────────────────────────
/** Figures for the screen: per line and for the order. Nothing is written. */
export async function quoteTx(tx: Tx, session: Session, input: QuoteInput) {
  const lines = await priceLines(tx, session, input, { checkOverride: false });
  const d = input.delivery;
  const forAddons = lines.map((l) => ({ productId: l.productId, pricingBreakdown: l.breakdown }));
  const addons: Array<{ name: string; unitPrice: string; qty: string; amount: string }> = [];
  for (const a of input.addons) {
    const row = await addonRowFor(tx, session, forAddons, a);
    addons.push({ name: row.name, unitPrice: row.unitPrice, qty: new Decimal(a.qty).toString(), amount: new Decimal(row.unitPrice).mul(a.qty).toFixed(2) });
  }
  const totals = quoteRental({
    lines: lines.map((l) => ({ rent: l.rent, insurance: l.insuranceAmount, deposit: l.deposit })),
    discountType: input.discountType, discountValue: input.discountValue,
    deliveryCharge: d.required ? d.charge : 0, pickupCharge: d.required ? d.pickupCharge : 0,
    addons: addons.reduce((x, a) => x.plus(a.amount), new Decimal(0)),
  });
  return {
    lines: lines.map((l) => ({ productId: l.productId, serialId: l.serialId, name: l.name, qty: l.qty.toString(), hours: l.hours, label: l.label, rent: l.rent, computedRent: l.computedRent, insurance: l.insuranceAmount, deposit: l.deposit.toFixed(2) })),
    addons,
    totals,
  };
}

/** Create or edit a quote (draft) or a confirmed rental (its bookings and draft bill follow). */
export async function saveRentalTx(tx: Tx, session: Session, input: SaveRentalInput) {
  const bid = session.business!.id;
  await assertFleet(tx, session, input.locationId);
  await assertCustomer(tx, bid, input.contactId);
  if (input.discountValue > 0 && !can(session, "rental.edit_price")) throw new AppError("A discount needs permission: rental.edit_price", "discountValue");
  if (input.discountType === "percentage" && input.discountValue > 100) throw new AppError("Discount can't be more than 100%", "discountValue");
  const priced = await priceLines(tx, session, input, { checkOverride: true });
  const delivery = { required: input.delivery.required, address: input.delivery.address ?? undefined, charge: input.delivery.required ? input.delivery.charge : 0, pickupCharge: input.delivery.required ? input.delivery.pickupCharge : 0 };
  const deposit = priced.reduce((a, l) => a.plus(l.deposit), new Decimal(0));
  const header = {
    contactId: input.contactId, locationId: input.locationId, startAt: input.startAt, endAt: input.endAt, delivery,
    depositRequired: deposit.toFixed(4), discountType: input.discountValue > 0 ? input.discountType ?? "fixed" : null, discountValue: new Decimal(input.discountValue).toFixed(4), notes: input.notes,
  };
  let r: Rental;
  if (input.id) {
    const cur = await lockRental(tx, session, input.id);
    if (cur.status !== "draft" && cur.status !== "confirmed") throw new AppError(`A rental that is ${cur.status} can't be edited — use Extend / Take back`);
    if (cur.status === "confirmed" && cur.locationId !== input.locationId) throw new AppError("The fleet location can't change after Confirm", "locationId");
    await tx.delete(s.rentalBookings).where(and(eq(s.rentalBookings.rentalId, cur.id), eq(s.rentalBookings.status, "held")));
    await tx.delete(s.rentalLines).where(eq(s.rentalLines.rentalId, cur.id));
    [r] = await tx.update(s.rentalOrders).set({ ...header, updatedAt: new Date() }).where(eq(s.rentalOrders.id, cur.id)).returning() as [Rental];
  } else {
    if (!can(session, "rental.create")) throw new AppError("You need permission: rental.create");
    const rentNo = await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "rental", fyStartMonth: session.business!.fyStartMonth ?? 4, timeZone: session.business!.timeZone });
    [r] = await tx.insert(s.rentalOrders).values({ businessId: bid, rentNo, status: "draft", publicToken: `${bid}-${newPublicToken()}`, createdBy: session.user.id, ...header }).returning() as [Rental];
  }
  await tx.insert(s.rentalLines).values(priced.map((l) => ({
    businessId: bid, rentalId: r.id, productId: l.productId, qty: l.qty.toFixed(4), serialId: l.serialId, startAt: input.startAt, endAt: input.endAt,
    pricingBreakdown: l.breakdown, rentAmount: l.rent, insurance: l.insurance, insuranceAmount: l.insuranceAmount,
    priceOverride: l.priceOverride, overrideReason: l.overrideReason, depositAmount: l.deposit.toFixed(4),
  })));
  const addonNames: string[] = [];
  if (!input.id && input.addons.length) {
    const forAddons = priced.map((l) => ({ productId: l.productId, pricingBreakdown: l.breakdown }));
    for (const a of input.addons) {
      const row = await addonRowFor(tx, session, forAddons, a);
      const qty = new Decimal(a.qty);
      await tx.insert(s.rentalOrderAddons).values({ businessId: bid, rentalId: r.id, ...row, qty: qty.toFixed(4), amount: new Decimal(row.unitPrice).mul(qty).toFixed(2), createdBy: session.user.id });
      addonNames.push(`${row.name}${qty.gt(1) ? ` × ${qty.toString()}` : ""}`);
    }
  } else if (input.id) await repriceAddons(tx, r.id); // per-tier add-ons follow new dates / items
  if (r.status === "confirmed") { await createBookings(tx, session, r); await syncBill(tx, session, r); }
  const overrides = priced.filter((l) => l.priceOverride != null);
  const notes = [overrides.length ? `Price changed: ${overrides.map((l) => `${l.name} ${l.computedRent} → ${l.priceOverride} (${l.overrideReason})`).join("; ")}` : null, addonNames.length ? `Add-ons: ${addonNames.join(", ")}` : null].filter(Boolean);
  await event(tx, session, r.id, input.id ? "updated" : "created", notes.length ? notes.join(" · ") : null);
  if (overrides.length) await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "rental", entityId: r.id, action: "price_override", changes: { lines: overrides.map((l) => ({ productId: l.productId, computed: l.computedRent, override: l.priceOverride, reason: l.overrideReason })) } });
  return { id: r.id, rentNo: r.rentNo, status: r.status };
}

// ───────────────────────────── lifecycle ─────────────────────────────
export async function confirmRentalTx(tx: Tx, session: Session, id: number) {
  const r = await lockRental(tx, session, id);
  if (r.status !== "draft") throw new AppError(`This rental is already ${r.status}`);
  await assertFleet(tx, session, r.locationId);
  await requote(tx, session, r);
  await createBookings(tx, session, r);
  const [up] = await tx.update(s.rentalOrders).set({ status: "confirmed", confirmedAt: new Date(), updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id)).returning() as [Rental];
  const bill = await syncBill(tx, session, up);
  await event(tx, session, r.id, "confirmed", null, bill.grandTotal);
  return { id: r.id, billId: bill.id };
}

/** Hand over: bookings → out, units → rented; take the deposit (held, not wallet) and / or an advance (wallet). */
export async function handOverTx(tx: Tx, session: Session, input: z.infer<typeof handOverSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "confirmed") throw new AppError(r.status === "draft" ? "Confirm the rental first" : `This rental is already ${r.status}`);
  if (rentalSettings(session.business!.settings).idProofRequired) {
    const n = await countAttachments(tx, bid, "rental", r.id, "id_proof") + await countAttachments(tx, bid, "contact", r.contactId, "id_proof");
    if (!n) throw new AppError("The customer's ID proof is needed before hand over — add it under ID proof & photos");
  }
  if (rentalSettings(session.business!.settings).signatureAtHandover && !(await hasSignature(tx, bid, "rental", r.id, "handover")))
    throw new AppError("The customer must sign before the items are handed over", "signature");
  const now = new Date();
  const bookings = await tx.select().from(s.rentalBookings).where(and(eq(s.rentalBookings.rentalId, r.id), eq(s.rentalBookings.status, "held")));
  for (const b of bookings) {
    if (b.serialId) {
      const [u] = await tx.execute<{ status: string; serial_number: string; location_id: number | null }>(sql`select status, serial_number, location_id::int from product_serials where id = ${b.serialId} and business_id = ${bid} for update`);
      if (!u || u.status !== "in_stock" || Number(u.location_id) !== r.locationId) throw new AppError(`${u?.serial_number ?? "A unit"} is ${u?.status?.replace(/_/g, " ") ?? "missing"} — it can't be handed over`);
      await tx.update(s.productSerials).set({ status: "rented", updatedAt: now }).where(eq(s.productSerials.id, b.serialId));
      await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: b.serialId, event: "rented", fromStatus: "in_stock", toStatus: "rented", locationId: r.locationId, note: r.rentNo, userId: session.user.id, at: now });
    }
    await tx.update(s.rentalBookings).set({ status: "out", handedOverAt: now }).where(eq(s.rentalBookings.id, b.id));
  }
  if (input.deposit) await collect(tx, session, r, "deposit", input.deposit);
  if (input.advance) await collect(tx, session, r, "advance", input.advance);
  await tx.update(s.rentalOrders).set({ status: "out", handedOverAt: now, updatedAt: now }).where(eq(s.rentalOrders.id, r.id));
  await event(tx, session, r.id, "handed_over", input.note ?? `${bookings.length} item${bookings.length === 1 ? "" : "s"} handed over`);
  return { id: r.id };
}

export async function collect(tx: Tx, session: Session, r: Rental, kind: "deposit" | "advance", m: z.infer<typeof moneyIn>) {
  if (kind === "deposit" && !can(session, "rental.deposit_collect")) throw new AppError("Taking a deposit needs permission: rental.deposit_collect");
  await takeMoney(tx, session, { paymentMethodId: m.paymentMethodId, accountId: m.accountId, amount: m.amount, referenceNo: m.referenceNo, contactId: r.contactId, locationId: r.locationId, purpose: kind === "deposit" ? "deposit" : "payment", refType: "rental", refId: r.id, note: `${kind === "deposit" ? "Deposit" : "Advance"} — ${r.rentNo}` });
  await event(tx, session, r.id, kind === "deposit" ? "deposit_taken" : "advance_taken", null, m.amount);
}

/** Take a deposit or an advance on its own (confirmed / out / returned). */
export async function collectTx(tx: Tx, session: Session, input: z.infer<typeof collectSchema>) {
  const r = await lockRental(tx, session, input.id);
  if (!["confirmed", "out", "returned"].includes(r.status)) throw new AppError(`Money can't be taken on a rental that is ${r.status}`);
  await collect(tx, session, r, input.kind, input.money);
  return { id: r.id };
}

/**
 * New end for the whole rental, or for some of its lines (per-line extend): availability again for the extra time,
 * re-price from the solver, bill follows. The order's end becomes the latest line end. Returns the change in the total.
 */
export async function extendTx(tx: Tx, session: Session, input: z.infer<typeof extendSchema>, opts: { preview?: boolean } = {}) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "confirmed" && r.status !== "out") throw new AppError(`A rental that is ${r.status} can't be extended`);
  const allLines = await linesOf(tx, r.id);
  const addons0 = await addonsOf(tx, r.id);
  const before = totalsOf(r, allLines, addons0);
  const live = await tx.select().from(s.rentalBookings).where(and(eq(s.rentalBookings.rentalId, r.id), inArray(s.rentalBookings.status, ["held", "out"])));
  const liveLines = new Set(live.map((b) => b.rentalLineId));
  const pick = input.lineIds.length ? allLines.filter((l) => input.lineIds.includes(l.id)) : allLines.filter((l) => liveLines.has(l.id));
  if (input.lineIds.length && pick.length !== new Set(input.lineIds).size) throw new AppError("Unknown item on this rental");
  if (!pick.length) throw new AppError("Nothing on this rental is still out to extend");
  for (const l of pick) {
    if (!liveLines.has(l.id)) throw new AppError("That item is already back — it can't be extended");
    if (!(input.endAt.getTime() > l.endAt.getTime())) throw new AppError("The new end must be after the current end", "endAt");
  }
  const prods = await products(tx, bid, pick.map((l) => l.productId));
  const ids = new Set(pick.map((l) => l.id));
  for (const b of live.filter((x) => ids.has(x.rentalLineId))) {
    if (b.serialId) await assertUnitFree(tx, { businessId: bid, serialId: b.serialId, productId: b.productId, locationId: r.locationId, start: b.startAt, end: input.endAt, excludeRentalId: r.id });
  }
  // bulk: the extra time per product, all this rental's other bookings excluded (they are counted in qty below)
  const bulk = new Map<number, { qty: Decimal; from: Date }>();
  for (const b of live.filter((x) => ids.has(x.rentalLineId) && !x.serialId)) {
    const cur = bulk.get(b.productId);
    bulk.set(b.productId, { qty: (cur?.qty ?? new Decimal(0)).plus(b.qty), from: cur && cur.from < b.endAt ? cur.from : b.endAt });
  }
  for (const [productId, v] of bulk) {
    // other live bookings of this rental for the same product overlapping the extra time also need room
    const mine = live.filter((x) => !ids.has(x.rentalLineId) && !x.serialId && x.productId === productId && x.endAt > v.from).reduce((a, x) => a.plus(x.qty), new Decimal(0));
    await assertBulkFree(tx, { businessId: bid, productId, locationId: r.locationId, start: v.from, end: input.endAt, qty: v.qty.plus(mine), name: prods.get(productId)?.name ?? "Item", excludeRentalId: r.id });
  }
  await tx.update(s.rentalLines).set({ endAt: input.endAt }).where(and(eq(s.rentalLines.rentalId, r.id), inArray(s.rentalLines.id, [...ids])));
  await tx.update(s.rentalBookings).set({ endAt: input.endAt }).where(and(eq(s.rentalBookings.rentalId, r.id), inArray(s.rentalBookings.rentalLineId, [...ids]), inArray(s.rentalBookings.status, ["held", "out"])));
  const newEnd = new Date(Math.max(input.endAt.getTime(), ...allLines.filter((l) => !ids.has(l.id)).map((l) => l.endAt.getTime())));
  const [up] = await tx.update(s.rentalOrders).set({ endAt: newEnd, updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id)).returning() as [Rental];
  await requote(tx, session, up);
  const after = totalsOf(up, await linesOf(tx, r.id), await addonsOf(tx, r.id));
  const delta = new Decimal(after.total).minus(before.total);
  if (opts.preview) return { id: r.id, before: before.total, after: after.total, delta: delta.toFixed(2) };
  await syncBill(tx, session, up);
  const which = input.lineIds.length ? pick.map((l) => prods.get(l.productId)?.name ?? "Item").join(", ") : "all items";
  await event(tx, session, r.id, "extended", `${which} → ${input.endAt.toISOString()}`, delta);
  return { id: r.id, before: before.total, after: after.total, delta: delta.toFixed(2) };
}

/** Get the "Rental loss" stock adjustment reason (made on first use). */
async function lossReason(tx: Tx, bid: number, kind: "lost" | "damaged" = "lost") {
  const code = kind === "lost" ? "RENTAL_LOSS" : "RENTAL_DAMAGE";
  const [hit] = await tx.select().from(s.stockAdjustmentReasons).where(and(eq(s.stockAdjustmentReasons.businessId, bid), eq(s.stockAdjustmentReasons.code, code)));
  if (hit) return hit;
  const [made] = await tx.insert(s.stockAdjustmentReasons).values({ businessId: bid, code, name: kind === "lost" ? "Rental loss" : "Rental damage", direction: "out", category: "normal", isSystem: true }).returning();
  return made!;
}

/** Write a lost unit / qty off at the fleet location: a stock adjustment (reason "Rental loss") at cost. */
export async function writeOff(tx: Tx, session: Session, r: Rental, o: { productId: number; qty: Decimal; serialId: number | null; kind?: "lost" | "damaged" }) {
  const bid = session.business!.id;
  const reason = await lossReason(tx, bid, o.kind ?? "lost");
  let variationId: number; let serial: string | null = null;
  if (o.serialId) {
    const [u] = await tx.select({ v: s.productSerials.variationId, n: s.productSerials.serialNumber }).from(s.productSerials).where(and(eq(s.productSerials.id, o.serialId), eq(s.productSerials.businessId, bid)));
    variationId = u!.v; serial = u!.n;
  } else {
    const [v] = await tx.execute<{ id: number }>(sql`select v.id::int from variations v left join stock_levels sl on sl.variation_id = v.id and sl.location_id = ${r.locationId}
      where v.product_id = ${o.productId} and v.business_id = ${bid} order by coalesce(sl.qty_on_hand, 0) desc, v.id limit 1`);
    if (!v) return null;
    variationId = Number(v.id);
  }
  const at = new Date();
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId: r.locationId, docType: "stock_adjustment", fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [d] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, type: "stock_adjustment", status: "final", docNo, docDate: at, locationId: r.locationId, createdBy: session.user.id, finalisedAt: at, referenceNo: r.rentNo, notes: `${reason.name} — ${r.rentNo}`, meta: { reasonId: reason.id, reasonCode: reason.code, category: reason.category, amountRecovered: 0, rentalId: r.id } }).returning({ id: s.documents.id });
  const [l] = await tx.insert(s.documentLines).values({ documentId: d!.id, lineNo: 1, productId: o.productId, variationId, quantity: o.qty.neg().toFixed(4), unitPriceExc: "0", unitPriceInc: "0", lineTotal: "0", serialNumbers: serial ? [serial] : null }).returning({ id: s.documentLines.id });
  // the stock engine only takes a unit in stock: the rented unit is put back for the moment it is written off
  if (o.serialId) await tx.update(s.productSerials).set({ status: "in_stock" }).where(eq(s.productSerials.id, o.serialId));
  const res = await issueStock(tx, { businessId: bid, locationId: r.locationId, variationId, productId: o.productId, type: "adjustment_out", qty: o.qty.toFixed(4), documentId: d!.id, documentLineId: l!.id, movedAt: at, createdBy: session.user.id, serials: serial ? [serial] : undefined, allowNegative: false });
  await tx.update(s.documentLines).set({ unitPriceExc: res.unitCost, unitPriceInc: res.unitCost, lineTotal: res.totalCost, ...(await lotsForLine(tx, l!.id)) }).where(eq(s.documentLines.id, l!.id));
  await tx.update(s.documents).set({ subtotal: res.totalCost, grandTotal: res.totalCost }).where(eq(s.documents.id, d!.id));
  if (o.serialId) {
    await tx.update(s.productSerials).set({ status: "lost", updatedAt: at }).where(eq(s.productSerials.id, o.serialId));
    await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: o.serialId, event: "status_changed", documentId: d!.id, fromStatus: "scrapped", toStatus: "lost", locationId: r.locationId, note: `Lost on rent ${r.rentNo}`, userId: session.user.id, at });
  }
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "stock_adjustment", entityId: d!.id, action: "created", changes: { reason: reason.code, value: res.totalCost, rentalId: r.id } });
  return { id: d!.id, docNo };
}

/**
 * Take back: per booking time back + condition. Late fee from the solver beyond end + grace (waiving needs
 * rental.waive_late_fee and a reason); damage / lost charge (rental.charge_damage) on the bill; a unit goes back in
 * stock / damaged / lost (written off). Bulk: the damaged or lost qty is written off from the fleet (stock adjustment
 * "Rental damage" / "Rental loss" through the stock engine). Early return: the full booked period stays charged, or —
 * setting "re-quote" — the line is priced again to the actual time. Add-ons: what came back, and a charge for the rest.
 */
export async function takeBackTx(tx: Tx, session: Session, input: z.infer<typeof takeBackSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "out") throw new AppError(r.status === "confirmed" ? "Hand it over first" : `This rental is ${r.status}`);
  const cfg = rentalSettings(session.business!.settings);
  const grace = cfg.graceMinutes;
  const now = new Date();
  const lines = await linesOf(tx, r.id);
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const prods = await products(tx, bid, lines.map((l) => l.productId));
  const rates = await ratesFor(tx, bid, lines.map((l) => l.productId));
  let fees = new Decimal(0);
  const details: Array<{ bookingId: number; name: string; lateHours: number; lateLabel: string; lateFee: string; waived: boolean; damage: string; early: string | null }> = [];
  for (const it of input.items) {
    const [b] = await tx.select().from(s.rentalBookings).where(and(eq(s.rentalBookings.id, it.bookingId), eq(s.rentalBookings.rentalId, r.id), eq(s.rentalBookings.businessId, bid))).for("update");
    if (!b) throw new AppError("Unknown item on this rental");
    if (b.status !== "out") throw new AppError("That item is not out");
    const name = prods.get(b.productId)?.name ?? "Item";
    const back = it.returnedAt ?? now;
    // bulk partial return: split the booking — what comes back now is closed below, the rest stays out on a new booking
    let rest = new Decimal(0);
    if (!b.serialId && it.qty != null) {
      const backQty = new Decimal(it.qty);
      if (backQty.lte(0)) throw new AppError(`${name}: say how many came back`);
      if (backQty.gt(b.qty)) throw new AppError(`${name}: only ${new Decimal(b.qty).toString()} are out`);
      rest = new Decimal(b.qty).minus(backQty);
      if (rest.gt(0)) {
        await tx.insert(s.rentalBookings).values({ businessId: bid, rentalId: r.id, rentalLineId: b.rentalLineId, productId: b.productId, serialId: null, qty: rest.toFixed(4), startAt: b.startAt, endAt: b.endAt, status: "out", handedOverAt: b.handedOverAt });
        await tx.update(s.rentalBookings).set({ qty: backQty.toFixed(4) }).where(eq(s.rentalBookings.id, b.id));
        b.qty = backQty.toFixed(4);
      }
    }
    if (back.getTime() < b.startAt.getTime()) throw new AppError(`${name}: the time back is before the start`);
    const late = lateFee(rates.get(b.productId) ?? [], b.endAt, back, b.qty, grace);
    let fee = new Decimal(late.amount);
    if (it.waiveLateFee && fee.gt(0)) {
      if (!can(session, "rental.waive_late_fee")) throw new AppError("Waiving a late fee needs permission: rental.waive_late_fee");
      if (!it.waiveReason) throw new AppError(`${name}: say why the late fee is waived`);
      fee = new Decimal(0);
    }
    const damage = new Decimal(it.damageCharge);
    if (damage.gt(0) && !can(session, "rental.charge_damage")) throw new AppError("Charging damage needs permission: rental.charge_damage");
    // bulk: how much of it is bad (written off); a unit is all or nothing
    const bad = b.serialId ? new Decimal(it.condition === "good" ? 0 : 1)
      : it.condition === "good" ? new Decimal(0) : it.badQty != null ? new Decimal(it.badQty) : new Decimal(b.qty);
    if (!b.serialId && (bad.lt(0) || bad.gt(b.qty))) throw new AppError(`${name}: damaged / lost qty can't be more than ${new Decimal(b.qty).toString()}`);
    if (it.condition !== "good" && bad.lte(0)) throw new AppError(`${name}: say how many are ${it.condition}`);
    await tx.update(s.rentalBookings).set({ status: "returned", returnedAt: back, returnCondition: it.condition, lateFee: fee.toFixed(4), lateFeeWaivedBy: it.waiveLateFee && late.hours ? session.user.id : null, badQty: b.serialId ? "0" : bad.toFixed(4), note: it.note }).where(eq(s.rentalBookings.id, b.id));
    await tx.update(s.rentalLines).set({ lateFee: sql`${s.rentalLines.lateFee} + ${fee.toFixed(4)}`, damageCharge: sql`${s.rentalLines.damageCharge} + ${damage.toFixed(4)}` }).where(eq(s.rentalLines.id, b.rentalLineId));
    if (b.serialId) {
      if (it.condition === "lost") await writeOff(tx, session, r, { productId: b.productId, qty: new Decimal(1), serialId: b.serialId, kind: "lost" });
      else {
        const to = it.condition === "damaged" ? "damaged" : "in_stock";
        await tx.update(s.productSerials).set({ status: to, updatedAt: now }).where(eq(s.productSerials.id, b.serialId));
        await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: b.serialId, event: "status_changed", fromStatus: "rented", toStatus: to, locationId: r.locationId, note: `Back from rent ${r.rentNo}`, userId: session.user.id, at: now });
      }
    } else if (bad.gt(0)) {
      await writeOff(tx, session, r, { productId: b.productId, qty: bad, serialId: null, kind: it.condition === "lost" ? "lost" : "damaged" });
    }
    // early return, setting "re-quote": price the line again to the actual time (only once all its bookings are back)
    let early: string | null = null;
    const l = lineById.get(b.rentalLineId);
    if (cfg.earlyReturn === "requote" && l && back.getTime() + grace * 60000 < b.endAt.getTime() && !l.priceOverride) {
      const [open] = await tx.execute<{ n: number }>(sql`select count(*)::int n from rental_bookings where rental_line_id = ${l.id} and status in ('held', 'out')`);
      if (Number(open?.n ?? 0) === 0 && new Decimal(l.billedRent ?? 0).lte(0)) {
        const q = quoteLine({ rates: rates.get(l.productId) ?? [], start: l.startAt, end: back, qty: l.qty, insurance: l.insurance, graceMinutes: grace });
        if (new Decimal(q.rent).lt(l.rentAmount)) {
          early = new Decimal(l.rentAmount).minus(q.rent).toFixed(2);
          await tx.update(s.rentalLines).set({ endAt: back, rentAmount: q.rent, insuranceAmount: q.insurance, pricingBreakdown: q.parts.map((x) => ({ tier: x.tier, hours: x.hours, units: x.units, unitPrice: x.unitPrice, amount: x.amount })) }).where(eq(s.rentalLines.id, l.id));
        }
      }
    }
    fees = fees.plus(fee).plus(damage);
    details.push({ bookingId: b.id, name, lateHours: late.hours, lateLabel: late.label, lateFee: late.amount, waived: it.waiveLateFee && late.hours > 0, damage: damage.toFixed(2), early });
    const bits = [rest.gt(0) ? `${new Decimal(b.qty).toString()} back, ${rest.toString()} still out` : null, it.condition === "good" ? "good" : `${b.serialId ? "" : `${bad.toString()} `}${it.condition}`, late.hours ? (it.waiveLateFee ? `late ${late.label}, fee waived: ${it.waiveReason}` : `late ${late.label}: ${late.amount}`) : null, damage.gt(0) ? `charge ${damage.toFixed(2)}` : null, early ? `back early, re-quoted −${early}` : null, it.note].filter(Boolean);
    await event(tx, session, r.id, "returned", `${name}: ${bits.join(" · ")}`, fee.plus(damage).gt(0) ? fee.plus(damage) : null);
  }
  // add-ons checklist
  if (input.addons.length) {
    const mine = new Map((await addonsOf(tx, r.id)).map((a) => [a.id, a]));
    for (const a of input.addons) {
      const row = mine.get(a.id);
      if (!row) throw new AppError("Unknown add-on on this rental");
      const charge = new Decimal(a.charge);
      if (charge.gt(0) && !can(session, "rental.charge_damage")) throw new AppError("Charging damage needs permission: rental.charge_damage");
      if (new Decimal(a.qtyReturned).gt(row.qty)) throw new AppError(`${row.name}: more back than went out`);
      const cond = a.condition === "good" && new Decimal(a.qtyReturned).lt(row.qty) ? "missing" : a.condition;
      await tx.update(s.rentalOrderAddons).set({ qtyReturned: new Decimal(a.qtyReturned).toFixed(4), returnCondition: cond, charge: charge.toFixed(4) }).where(eq(s.rentalOrderAddons.id, row.id));
      fees = fees.plus(charge);
      if (cond !== "good" || charge.gt(0)) await event(tx, session, r.id, "addon_returned", `${row.name}: ${new Decimal(a.qtyReturned).toString()} of ${new Decimal(row.qty).toString()} back, ${cond}`, charge.gt(0) ? charge : null);
    }
  }
  const [left] = await tx.execute<{ n: number }>(sql`select count(*)::int n from rental_bookings where rental_id = ${r.id} and status = 'out'`);
  const allBack = Number(left?.n ?? 0) === 0;
  const [up] = await tx.update(s.rentalOrders).set(allBack ? { status: "returned", returnedAt: now, updatedAt: now } : { updatedAt: now }).where(eq(s.rentalOrders.id, r.id)).returning() as [Rental];
  await syncBill(tx, session, up);
  return { id: r.id, allBack, charges: fees.toFixed(2), items: details };
}

/** What is held / owed on a rental right now. */
export async function moneyOf(tx: Tx, bid: number, r: Pick<Rental, "id" | "saleDocumentId">) {
  const held = (await depositsHeld(tx, bid, "rental", r.id)).reduce((a, d) => a.plus(d.held), new Decimal(0));
  const adv = await advancesFor(tx, bid, "rental", r.id);
  let bill: { id: number; docNo: string | null; status: string; total: string; paid: string } | null = null;
  if (r.saleDocumentId) {
    const [d] = await tx.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, total: s.documents.grandTotal, paid: s.documents.paidTotal }).from(s.documents).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.businessId, bid)));
    bill = d ?? null;
  }
  const due = bill && bill.status === "final" ? Decimal.max(new Decimal(bill.total).minus(bill.paid), 0) : null;
  return { held: held.toFixed(2), advanceTaken: new Decimal(adv.taken).toFixed(2), advanceLeft: Decimal.max(new Decimal(adv.left), 0).toFixed(2), bill, due: due?.toFixed(2) ?? null };
}

/**
 * Bill & settle: finalise the bill (advance from the wallet), optionally use the deposit for what is still due
 * (allocated to the bill → income through its lines), collect the rest, refund what is left of the deposit.
 * Closed once the bill is final and no deposit is held.
 */
export async function settleTx(tx: Tx, session: Session, input: z.infer<typeof settleSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status !== "returned") throw new AppError(r.status === "out" ? "Take everything back first" : `This rental is ${r.status}`);
  if (!r.saleDocumentId) throw new AppError("This rental has no bill");
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.businessId, bid))).for("update");
  if (!doc) throw new AppError("This rental has no bill");
  const heldOf = async () => (await depositsHeld(tx, bid, "rental", r.id)).reduce((a, d) => a.plus(d.held), new Decimal(0));
  let held = await heldOf();
  if (input.useDeposit && held.gt(0) && !can(session, "rental.deposit_apply")) throw new AppError("Using the deposit needs permission: rental.deposit_apply");
  let depositUsed = new Decimal(0);
  if (doc.status === "draft") {
    const b = await billLines(tx, session, r);
    const total = billTotal(b);
    const adv = Decimal.max(new Decimal((await advancesFor(tx, bid, "rental", r.id)).left), 0);
    const wallet = Decimal.min(adv, total);
    const depositUse = input.useDeposit ? Decimal.min(held, Decimal.max(total.minus(wallet), 0)) : new Decimal(0);
    await saveSaleTx(tx, session, saleSchema.parse({
      id: doc.id, status: "final", subType: "rental", contactId: r.contactId, locationId: r.locationId, referenceNo: r.rentNo, notes: `Rental ${r.rentNo}`,
      lines: b.lines, ...discountOf(b), walletAmount: Number(wallet.toFixed(2)), walletPrefer: { refType: "rental", refIds: [r.id] }, advancePaid: Number(depositUse.toFixed(2)), payments: input.payments,
    }));
    if (depositUse.gt(0)) depositUsed = await applyDeposits(tx, bid, "rental", r.id, doc.id, depositUse);
  } else if (doc.status === "final") {
    const due = () => tx.select({ total: s.documents.grandTotal, paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, doc.id)).then(([d]) => Decimal.max(new Decimal(d!.total).minus(d!.paid), 0));
    if (input.useDeposit) { const want = Decimal.min(held, await due()); if (want.gt(0)) depositUsed = await applyDeposits(tx, bid, "rental", r.id, doc.id, want); }
    if (input.payments.length) {
      const [d] = await tx.select({ total: s.documents.grandTotal, paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, doc.id));
      const methods = await paymentMethodsFor(tx, bid, input.payments);
      const reg = await openRegisterFor(tx, session.user.id);
      await postPayments(tx, session, doc.id, { locationId: r.locationId, contactId: r.contactId }, input.payments, methods, d!.total, new Date(), reg?.id ?? null, Number(d!.paid));
      await refreshPaid(tx, doc.id);
    }
  } else throw new AppError("The rental bill was cancelled");
  held = await heldOf();
  let refunded = new Decimal(0);
  if (input.refund && held.gt(0)) {
    if (!can(session, "rental.deposit_refund")) throw new AppError("Refunding the deposit needs permission: rental.deposit_refund");
    refunded = await refundDeposits(tx, session, "rental", r.id, { amount: held, paymentMethodId: input.refund.paymentMethodId, accountId: input.refund.accountId, contactId: r.contactId, locationId: r.locationId });
    held = held.minus(refunded);
  }
  const m = await moneyOf(tx, bid, r);
  const closed = held.lte(0.005);
  if (closed) await tx.update(s.rentalOrders).set({ status: "closed", closedAt: new Date(), updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
  await event(tx, session, r.id, "settled", [m.bill?.docNo ? `Bill ${m.bill.docNo}` : null, depositUsed.gt(0) ? `deposit used ${depositUsed.toFixed(2)}` : null, refunded.gt(0) ? `deposit refunded ${refunded.toFixed(2)}` : null, m.due && Number(m.due) > 0 ? `due ${m.due}` : null].filter(Boolean).join(" · "), m.bill?.total ?? null);
  if (closed) await event(tx, session, r.id, "closed");
  return { id: r.id, billId: doc.id, docNo: m.bill?.docNo ?? null, due: m.due ?? "0.00", held: held.toFixed(2), depositUsed: depositUsed.toFixed(2), refunded: refunded.toFixed(2), closed };
}

/** Cancel from draft / confirmed / out (units must all be back). A cancellation fee becomes a final bill. */
export async function cancelRentalTx(tx: Tx, session: Session, input: z.infer<typeof cancelSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (!["draft", "confirmed", "out"].includes(r.status)) throw new AppError(`A rental that is ${r.status} can't be cancelled`);
  const [out] = await tx.execute<{ n: number }>(sql`select count(*)::int n from rental_bookings where rental_id = ${r.id} and status = 'out'`);
  if (Number(out?.n ?? 0) > 0) throw new AppError("Some items are still with the customer — take them back first");
  const held = (await depositsHeld(tx, bid, "rental", r.id)).reduce((a, d) => a.plus(d.held), new Decimal(0));
  if (held.gt(0.005)) throw new AppError("A deposit is still held — refund it first");
  await tx.update(s.rentalBookings).set({ status: "cancelled" }).where(and(eq(s.rentalBookings.rentalId, r.id), eq(s.rentalBookings.status, "held")));
  const fee = new Decimal(input.fee);
  if (r.saleDocumentId) {
    const [d] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.businessId, bid))).for("update");
    if (d?.status === "draft") {
      if (fee.gt(0)) {
        const { lines } = await billLines(tx, session, r, [{ description: `Cancellation fee — ${r.rentNo}`, amount: fee.toFixed(2) }]);
        const adv = Decimal.max(new Decimal((await advancesFor(tx, bid, "rental", r.id)).left), 0);
        await saveSaleTx(tx, session, saleSchema.parse({ id: r.saleDocumentId, status: "final", subType: "rental", contactId: r.contactId, locationId: r.locationId, referenceNo: r.rentNo, notes: `Rental ${r.rentNo} cancelled`, lines, walletAmount: Number(Decimal.min(adv, fee).toFixed(2)), walletPrefer: { refType: "rental", refIds: [r.id] } }));
      } else {
        await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: `Rental ${r.rentNo} cancelled: ${input.reason}` }).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.status, "draft")));
      }
    }
  } else if (fee.gt(0)) {
    const { lines } = await billLines(tx, session, r, [{ description: `Cancellation fee — ${r.rentNo}`, amount: fee.toFixed(2) }]);
    const adv = Decimal.max(new Decimal((await advancesFor(tx, bid, "rental", r.id)).left), 0);
    const res = await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "rental", contactId: r.contactId, locationId: r.locationId, referenceNo: r.rentNo, notes: `Rental ${r.rentNo} cancelled`, lines, walletAmount: Number(Decimal.min(adv, fee).toFixed(2)), walletPrefer: { refType: "rental", refIds: [r.id] } }));
    await tx.update(s.rentalOrders).set({ saleDocumentId: res.id }).where(eq(s.rentalOrders.id, r.id));
  }
  await tx.update(s.rentalOrders).set({ status: "cancelled", cancelledAt: new Date(), cancelReason: input.reason, updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
  await event(tx, session, r.id, "cancelled", input.reason, fee.gt(0) ? fee : null);
  return { id: r.id };
}

export async function rotateTokenTx(tx: Tx, session: Session, id: number) {
  const r = await lockRental(tx, session, id);
  const token = `${r.businessId}-${newPublicToken()}`;
  await tx.update(s.rentalOrders).set({ publicToken: token, updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
  await event(tx, session, r.id, "link_changed");
  return { token };
}

// ───────────────────────────── rates / units / settings ─────────────────────────────
/** Make a product rentable (unit-tracked needs serial numbers), its default deposit, and its rates per tier. */
export async function saveRatesTx(tx: Tx, session: Session, input: z.infer<typeof ratesSchema>) {
  const bid = session.business!.id;
  const [p] = await tx.select({ id: s.products.id, name: s.products.name, serial: s.products.enableSerialNumbers }).from(s.products).where(and(eq(s.products.id, input.productId), eq(s.products.businessId, bid), isNull(s.products.deletedAt)));
  if (!p) throw new AppError("Unknown product");
  if (input.isRentable && input.tracking === "unit" && !p.serial) throw new AppError(`${p.name} has no serial numbers — turn them on for the product, or rent it as bulk`, "tracking");
  const rates = input.rates.filter((r) => r.price != null);
  if (input.isRentable && !rates.length) throw new AppError("Give at least one rate", "rates");
  await tx.update(s.products).set({ isRentable: input.isRentable, rentalTracking: input.isRentable ? input.tracking : null, rentalDeposit: input.deposit == null ? null : new Decimal(input.deposit).toFixed(4), updatedAt: new Date() }).where(eq(s.products.id, p.id));
  await tx.delete(s.rentalRates).where(and(eq(s.rentalRates.businessId, bid), eq(s.rentalRates.productId, p.id)));
  if (rates.length) await tx.insert(s.rentalRates).values(rates.map((r) => ({ businessId: bid, productId: p.id, tier: r.tier, hours: TIER_HOURS[r.tier]!, price: new Decimal(r.price!).toFixed(4), insurancePrice: r.insurancePrice == null ? null : new Decimal(r.insurancePrice).toFixed(4), isActive: true })));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "product", entityId: p.id, action: "rental_rates", changes: { isRentable: input.isRentable, tracking: input.tracking, deposit: input.deposit, rates } });
  return { productId: p.id };
}

/** A damaged unit fixed: back in stock and bookable. */
export async function restoreUnitTx(tx: Tx, session: Session, serialId: number) {
  const bid = session.business!.id;
  const [u] = await tx.select().from(s.productSerials).where(and(eq(s.productSerials.id, serialId), eq(s.productSerials.businessId, bid))).for("update");
  if (!u) throw new AppError("Unknown unit");
  if (u.status !== "damaged" && u.status !== "under_maintenance") throw new AppError(`${u.serialNumber} is ${u.status.replace(/_/g, " ")}`);
  await tx.update(s.productSerials).set({ status: "in_stock", updatedAt: new Date() }).where(eq(s.productSerials.id, u.id));
  await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: u.id, event: "status_changed", fromStatus: u.status, toStatus: "in_stock", locationId: u.locationId, note: "Back in service", userId: session.user.id });
  return { id: u.id };
}

export async function saveSettingsTx(tx: Tx, session: Session, input: z.infer<typeof settingsSchema>) {
  const bid = session.business!.id;
  if (input.fleetLocationIds.length) {
    const ok = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), inArray(s.locations.id, input.fleetLocationIds)));
    if (ok.length !== new Set(input.fleetLocationIds).size) throw new AppError("Unknown location", "fleetLocationIds");
  }
  const rental = { graceMinutes: input.graceMinutes, earlyReturn: input.earlyReturn, idProofRequired: input.idProofRequired, terms: input.terms, insuranceTerms: input.insuranceTerms, cancellationFee: input.cancellationFee, autoMonthlyBill: input.autoMonthlyBill, signatureAtHandover: input.signatureAtHandover };
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{rental}', ${JSON.stringify(rental)}::jsonb), updated_at = now() where id = ${bid}`);
  await tx.update(s.locations).set({ isRentalFleet: sql`${s.locations.id} in ${input.fleetLocationIds.length ? input.fleetLocationIds : [-1]}` }).where(eq(s.locations.businessId, bid));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "rental_settings", changes: { ...rental, fleetLocationIds: input.fleetLocationIds } });
  return { ok: true };
}
