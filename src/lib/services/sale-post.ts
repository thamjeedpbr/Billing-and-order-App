import "server-only";
import { hasTakenBackParts } from "./repair-claims";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { editDaysOf, editWindowMessage, inEditWindow } from "@/lib/sale-rules";
import { can, type Session } from "@/lib/auth/session";
import { chargesTaxedFor, computeLine, computeTotals, findByClientKey, insertDocument, insertLines, refreshPaid, taxContextFor, type LineInput } from "./documents";
import { issueStock, lotsForLine, reverseDocumentStock, stockTargetsFor, type Tx } from "./stock";
import { holdBatchNumbers, makeForSale, unmakeForSale } from "./make-when-sold";
import { normaliseSerial, serialsField } from "@/lib/serials";
import { openRegisterFor } from "./register";
import { reversePaymentsTx } from "./payment-reverse";
import { nextToken, sendToKitchen, voidOrderTickets } from "./kitchen";
import { nextNumber } from "./numbering";
import { ulid } from "ulid";
import { customerBalanceSql, spendableWallet, spendWallet, tagWalletUse, walletBalance, walletPaymentIds } from "./customer-balance";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { marginBreakup } from "./tax";
import { usedDeviceSettings } from "./used-devices-config";
import { saleFeedbackTx } from "./feedback";
import { syncDocumentCommissions } from "./commissions";
import { getAccountsForMethod } from "@/lib/payments/account-fit";
import { agentModeOf } from "@/lib/commission-rules";
import { assertNotWithZatca, assertZatcaReady, zatcaPhase2On, zatcaSignTx } from "./zatca";
import { refundVoidedAdvancesTx } from "./advance-post";
import { freezePrintChoice } from "./print-templates";
import { queueAspTx } from "./asp";
import { logEvent } from "@/lib/db/log";
import { checkPointsTx, pointsOnBill, pointsPaymentIds, spendPointsTx, type PointsTogether } from "./loyalty-pay";
import { assertMyLocation, assertAccountsMine } from "@/lib/auth/locations";
import { accountOpenTo, branchRule } from "@/lib/payments/branch-accounts";
import { branchSetups } from "./branch-accounts";
import { moneyAmount } from "@/lib/money-input";

/**
 * Sale posting (modules/sales.md): build lines/totals, issue stock, record payments, send to kitchen — all on the caller's
 * transaction. Not a "use server" file: nothing here is callable from the browser; `saveSale` / `invoiceFromOrder` wrap it.
 */
const num = z.preprocess((v) => (v === "" || v == null ? "0" : v), z.coerce.number());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const lineSchema = z.object({
  variationId: z.coerce.number().int(), quantity: z.coerce.number().positive("Qty must be > 0"),
  unitPrice: num.pipe(z.number().min(0)), priceMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.pipe(z.number().min(0)).default(0),
  taxCategoryId: optInt, layerId: optInt,
  /** "Select batch" split across batches: exact quantities from chosen batches (empty = one batch / oldest first) */
  batches: z.array(z.object({ layerId: z.coerce.number().int().positive(), qty: z.coerce.number().positive() })).max(50).optional(),
  serials: serialsField,
  description: z.string().trim().nullable().default(null),
  name: z.string().trim().nullable().default(null),
  note: z.string().trim().nullable().default(null),
  isKitchenItem: z.boolean().default(false),
  kitchenNote: z.string().trim().nullable().default(null),
});
export const paymentSchema = z.object({ paymentMethodId: z.coerce.number().int(), accountId: optInt, amount: moneyAmount(undefined), referenceNo: z.string().trim().nullable().default(null), tendered: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().nullable()) });
export const saleSchema = z.object({
  /** POS idempotency key: one per cart — see findByClientKey. */
  clientKey: z.string().trim().min(8).max(64).nullable().default(null),
  id: optInt,                                            // existing draft to finalise / update
  status: z.enum(["draft", "final"]),
  /** repair / rental: the job's or rental's own bill (docs/25) — kept out of the parked-bills and draft lists */
  subType: z.enum(["pos", "invoice", "repair", "rental"]).default("pos"),
  contactId: optInt,                                     // null = walk-in
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  priceGroupId: optInt,
  docDate: z.string().nullable().default(null),
  referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.pipe(z.number().min(0)).default(0),
  shippingCharges: num.pipe(z.number().min(0)).default(0),
  otherCharges: z.array(z.object({ label: z.string().trim(), amount: num.pipe(z.number().min(0)) })).default([]),
  lines: z.array(lineSchema).min(1, "Add at least one item"),
  payments: z.array(paymentSchema).default([]),
  orderType: z.enum(["dine_in", "takeaway", "delivery"]).nullable().default(null),
  stationId: optInt,
  tableId: optInt,
  covers: optInt,
  promisedMins: optInt,
  staffNote: z.string().trim().nullable().default(null),
  /** modules/commissions.md: the sales agent who earns the commission on this bill (a staff member); null = the biller */
  commissionAgentId: optInt,
  advancePaid: num.pipe(z.number().min(0)).default(0),
  /** Pay this much from the customer's wallet (their advances). Capped on the server at the wallet and the bill. */
  walletAmount: num.pipe(z.number().min(0)).default(0),
  /** Server callers only (repair / rental): take the wallet money from these records' own advances first. */
  walletPrefer: z.object({ refType: z.enum(["repair_job", "rental"]), refIds: z.array(z.number().int()) }).optional(),
  /** Invoice raised from a sales order: reuse its token and kitchen state — never a second KOT / token. */
  fromOrder: z.object({ id: z.number().int(), tokenNo: z.string().nullable(), kitchenStatus: z.string().nullable() }).nullable().default(null),
  /** POS "Pay & complete": the customer takes the order now — billed and delivered, no kitchen ticket. */
  deliverNow: z.boolean().default(false),
  /** New bill on a phone, where there is no POS: its money goes to the biller's open register, if they have one */
  atCounter: z.boolean().default(false),
  /** Van sales (modules/lanes-field-sales.md): the round and run this bill was raised on, and where the rep stood. */
  laneId: optInt,
  tripId: optInt,
  geoLatitude: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(-90).max(90).nullable()).default(null),
  geoLongitude: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(-180).max(180).nullable()).default(null),
});
export type SaleInput = z.infer<typeof saleSchema>;

const posSetting = (session: Session, key: string) => ((session.business!.settings as Record<string, unknown>)?.pos as Record<string, unknown> | undefined)?.[key];
export const roundToWholeFor = (session: Session) => posSetting(session, "round_to_whole") === true;

/** Customer's account balance (= statement closing balance): advances and payments against the opening balance count. */
export async function customerOutstanding(tx: Tx, contactId: number) {
  const r = await tx.execute<{ due: string }>(sql`select ${customerBalanceSql(contactId)} as due`);
  return new Decimal(r[0]?.due ?? 0);
}

async function walkInId(tx: Tx, bid: number) {
  const w = (await tx.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, true))))[0];
  if (!w) throw new AppError("No walk-in customer configured");
  return w.id;
}

export async function getOrCreateCustomProduct(tx: Tx, businessId: number) {
  const customSku = `CUSTOM-${businessId}`;
  const existing = await tx
    .select({
      productId: s.products.id,
      variationId: s.variations.id,
    })
    .from(s.products)
    .innerJoin(s.variations, eq(s.variations.productId, s.products.id))
    .where(
      and(
        eq(s.products.businessId, businessId),
        eq(s.products.sku, customSku),
        isNull(s.products.deletedAt)
      )
    )
    .limit(1);

  if (existing[0]) return existing[0];

  let unit = (
    await tx
      .select({ id: s.units.id })
      .from(s.units)
      .where(and(eq(s.units.businessId, businessId), isNull(s.units.deletedAt)))
      .limit(1)
  )[0];

  if (!unit) {
    const [newUnit] = await tx
      .insert(s.units)
      .values({
        businessId,
        name: "Piece",
        shortName: "pc",
        allowDecimal: true,
      })
      .returning({ id: s.units.id });
    unit = newUnit!;
  }

  const [prod] = await tx
    .insert(s.products)
    .values({
      businessId,
      name: "Custom Item",
      sku: customSku,
      unitId: unit.id,
      type: "single",
      manageStock: false,
      notForSelling: false,
      isActive: true,
    })
    .returning({ id: s.products.id });

  const [variation] = await tx
    .insert(s.variations)
    .values({
      businessId,
      productId: prod!.id,
      name: "DEFAULT",
      sku: `CUSTOM-VAR-${businessId}`,
      sellPriceInc: "0",
      sellPriceExc: "0",
      purchasePriceExc: "0",
      purchasePriceInc: "0",
      profitPercent: "0",
      isActive: true,
    })
    .returning({ id: s.variations.id });

  return { productId: prod!.id, variationId: variation!.id };
}

/**
 * docs/06 §1 — the screens only hide the price / discount inputs; this is the real check. Without an edit-price key a
 * line can't go below the product's own prices (list price or any of its price-group prices); without a discount key
 * there is no line or bill discount. Custom items (no product) are priced by hand by design.
 */
export async function assertPricing(tx: Tx, session: Session, lines: Array<{ variationId: number; unitPrice: number; priceMode: "inclusive" | "exclusive"; discountValue: number; taxCategoryId: number | null }>, headerDiscount: number) {
  const bid = session.business!.id;
  if (!can(session, "pos.discount") && !can(session, "sale.edit_discount") && (headerDiscount > 0 || lines.some((l) => l.discountValue > 0))) throw new AppError("You need permission to give a discount (pos.discount)", "discountValue");
  if (can(session, "pos.edit_price") || can(session, "sale.edit_price")) return;
  const ids = [...new Set(lines.map((l) => l.variationId).filter((v) => v > 0))];
  if (!ids.length) return;
  const rows = await tx.execute<{ id: number; name: string; floor: string; floor_exc: string; tax_category_id: number | null }>(sql`
    select v.id, p.name, p.tax_category_id,
           least(v.sell_price_inc, coalesce((select min(case when vp.price_type = 'percentage' then round(v.sell_price_inc * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = v.id), v.sell_price_inc)) as floor,
           v.sell_price_exc as floor_exc
    from variations v join products p on p.id = v.product_id where v.business_id = ${bid} and v.id in ${ids}`);
  for (const l of lines) {
    const r = rows.find((x) => Number(x.id) === l.variationId); if (!r) continue; // unknown ids are rejected when the lines are inserted
    const floor = l.priceMode === "exclusive" ? Decimal.min(r.floor_exc, r.floor) : new Decimal(r.floor);
    l.taxCategoryId = r.tax_category_id == null ? null : Number(r.tax_category_id); // the product's own tax, not whatever the request says
    if (new Decimal(l.unitPrice).lt(floor.minus(0.01))) throw new AppError(`${r.name}: the price is ${floor.toFixed(2)} — changing it needs permission (pos.edit_price). If the price was updated, add the item again.`);
  }
}

async function buildSale(tx: Tx, session: Session, input: SaleInput, keepDate: Date | null = null) {
  const bid = session.business!.id;
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  if (!(await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid))))[0]) throw new AppError("Unknown location", "locationId");
  const contactId = input.contactId ?? (await walkInId(tx, bid));
  const contact = (await tx.select().from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt))))[0];
  if (!contact || contact.kind === "supplier") throw new AppError("Pick a customer", "contactId");
  // without sale.edit_date the bill is dated now (an edited invoice keeps its own date)
  const at = !can(session, "sale.edit_date") ? (keepDate ?? new Date()) : input.docDate ? atLocalDate(input.docDate, session.business!.timeZone) : new Date();
  const ctx = await taxContextFor(tx, bid, input.locationId, contactId, at.toISOString().slice(0, 10));
  // Bills raised from an order were priced (and checked) when the order was taken.
  // Repair and rental bills are priced by their own services (repair.edit_price / rental.edit_price, server quotes) and
  // reach here only from them — the public saveSale refuses those sub-types.
  if (!input.fromOrder && input.subType !== "repair" && input.subType !== "rental") await assertPricing(tx, session, input.lines, input.discountValue);
  // POS: a product marked "requires processing" (cutting) always goes to its station — also when a parked bill
  // or a quick-pay path doesn't send the flag. Bills raised from an order keep the order's own flags.
  const processing = new Set<number>();
  if (input.subType === "pos" && !input.fromOrder) {
    const ids = input.lines.map((l) => l.variationId).filter((v) => v > 0);
    if (ids.length) {
      const rows = await tx.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
        .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, ids), eq(s.products.requiresProcessing, true)));
      rows.forEach((r) => processing.add(r.id));
    }
  }
  const lines = []; let n = 1;
  for (const l of input.lines) {
    let varId = l.variationId;
    let desc = l.description || l.name || null;
    if (!varId || varId === 0) {
      const custom = await getOrCreateCustomProduct(tx, bid);
      varId = custom.variationId;
      desc = desc || "Custom Item";
    }
    const computed = await computeLine(tx, ctx, { ...l, variationId: varId, description: desc, priceMode: l.priceMode } as LineInput, n++);
    const kitchen = (l.isKitchenItem ?? false) || processing.has(varId);
    lines.push({
      ...computed,
      isKitchenItem: kitchen,
      kitchenNote: l.kitchenNote ?? (kitchen ? l.note ?? null : null),
      note: l.note ?? null,
    });
  }
  // used phones under the GST margin scheme: tax on the margin only (no-op for every other line)
  const margins = await applyMarginScheme(tx, bid, input.lines, lines);
  const roundToWhole = roundToWholeFor(session);
  const totals = computeTotals(lines, { discountType: input.discountType, discountValue: input.discountValue, shippingCharges: input.shippingCharges, otherCharges: input.otherCharges, roundToWhole, chargesTaxed: chargesTaxedFor(session.business) });
  
  const isKitchenOrder = lines.some((l) => l.isKitchenItem) || input.orderType != null;
  const promisedAt = input.promisedMins ? new Date(at.getTime() + input.promisedMins * 60000) : null;

  const header = {
    locationId: input.locationId,
    contactId,
    customerGroupId: contact.customerGroupId,
    // the counter and an order say which price was used: none = the normal price, chosen even for a customer with a group
    priceGroupId: input.priceGroupId ?? (input.subType === "pos" || input.fromOrder ? null : contact.priceGroupId),
    subType: input.subType,
    source: input.subType === "pos" ? "pos" : "invoice",
    docDate: at,
    referenceNo: input.referenceNo,
    notes: input.notes,
    orderType: input.orderType ?? null,
    stationId: input.stationId ?? null,
    tableId: input.tableId ?? null,
    covers: input.covers ?? null,
    isKitchenOrder,
    promisedAt,
    staffNote: input.staffNote ?? null,
    commissionAgentId: await agentFor(tx, session, input.commissionAgentId ?? null),
    laneId: input.laneId ?? null,
    tripId: input.tripId ?? null,
    geoLatitude: input.geoLatitude == null ? null : String(input.geoLatitude),
    geoLongitude: input.geoLongitude == null ? null : String(input.geoLongitude),
  };
  return { lines, totals, header, contact, at, isKitchenOrder, margins };
}

/** The sales agent picked on a bill: an active staff member of this business (an agent-flagged one in "dedicated agents" mode). */
async function agentFor(tx: Tx, session: Session, id: number | null) {
  if (!id) return null;
  const mode = agentModeOf(session.business!.settings);
  if (mode === "logged_in_user") return null; // the biller earns; a stale id from an old screen is ignored
  const [u] = await tx.select({ id: s.users.id, agent: s.users.isCommissionAgent }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true)));
  if (!u || (mode === "dedicated_agents" && !u.agent)) throw new AppError("Pick a sales agent from the list", "commissionAgentId");
  return u.id;
}

/** A user's max discount % (header + line discounts together, against the value before any discount). */
function assertDiscountLimit(session: Session, lines: Awaited<ReturnType<typeof buildSale>>["lines"], totals: Awaited<ReturnType<typeof buildSale>>["totals"]) {
  const maxDisc = session.user.maxSalesDiscountPercent != null ? Number(session.user.maxSalesDiscountPercent) : null;
  if (maxDisc != null && !can(session, "sale.edit_discount")) {
    // header + line discounts together, against the value before any discount
    const lineDisc = lines.reduce((a, l) => {
      const before = new Decimal(l.unitPriceBeforeDiscount);
      const off = l.lineDiscountType === "percentage" ? before.mul(l.lineDiscountValue).div(100) : new Decimal(l.lineDiscountType ? l.lineDiscountValue : 0);
      return a.plus(Decimal.min(off, before).mul(l.quantity));
    }, new Decimal(0));
    const gross = new Decimal(totals.subtotal).plus(lineDisc);
    const pct = gross.gt(0) ? new Decimal(totals.discountAmount).plus(lineDisc).div(gross).mul(100) : new Decimal(0);
    if (pct.gt(maxDisc)) throw new AppError(`Discount above your limit of ${maxDisc}%`, "discountValue");
  }
}

/** Products among these that track serial numbers / IMEIs. */
async function trackedProducts(tx: Tx, businessId: number, productIds: number[]) {
  if (!productIds.length) return new Set<number>();
  const rows = await tx.execute<{ id: number }>(sql`select id from products where business_id = ${businessId} and enable_serial_numbers and id in ${[...new Set(productIds)]}`);
  return new Set(rows.map((r) => Number(r.id)));
}

async function postStock(tx: Tx, session: Session, docId: number, lineIds: number[], lines: Awaited<ReturnType<typeof buildSale>>["lines"], input: SaleInput, at: Date) {
  const bid = session.business!.id;
  const allowNegative = posSetting(session, "allow_overselling") !== false; // default on (Settings → Business → POS & billing)
  const belowZero = new Set<string>();
  // Cut / prepared items take their stock from the raw product (× factor); non-stock lines move nothing.
  const targets = await stockTargetsFor(tx, bid, lines.map((l) => l.variationId));
  // Settings › Business › "Require serial when selling tracked products" (opt-in; off keeps FIFO picking for shops that
  // never recorded IMEIs). A bill made from an order is let through: the order screens have no unit picker.: a serial-tracked item must name
  // the unit(s) sold — otherwise FIFO would pick one and the customer's warranty would follow the wrong IMEI.
  const tracked = posSetting(session, "require_serial") === true && !input.fromOrder ? await trackedProducts(tx, bid, [...targets.values()].flatMap((t) => (t && t.own && t.factor.eq(1) ? [t.productId] : []))) : new Set<number>();
  // Select batch (sale.choose_batch): the line sells from that batch — so a deal's batch gets the sale and its profit
  if (input.lines.some((l) => l.layerId || l.batches?.length) && !can(session, "sale.choose_batch")) throw new AppError("You need permission to pick the batch to sell from (sale.choose_batch)", undefined, "STOCK");
  // Recipe items sold past their stock are made first, their ingredients taken out (Settings › Business › Manufacturing).
  // A line that names its batch or its units sells those, so it makes nothing.
  const needs = new Map<number, Decimal>();
  for (const [i, l] of lines.entries()) {
    const t = targets.get(l.variationId), from = input.lines[i];
    if (!t || (t.own && (from?.layerId || from?.batches?.length || from?.serials?.length))) continue;
    needs.set(t.variationId, (needs.get(t.variationId) ?? new Decimal(0)).plus(new Decimal(l.quantity).mul(t.factor).toDecimalPlaces(4)));
  }
  const used = await makeForSale(tx, session, { id: docId, locationId: input.locationId, at }, needs, allowNegative);
  if (allowNegative) for (const [v, name] of used) belowZero.add(`${v}:${name}`);
  const split: number[] = []; // line numbers split across batches: the edit screen brings their batches back
  for (const [i, l] of lines.entries()) {
    const target = targets.get(l.variationId); if (!target) continue;
    const own = target.own; // a batch picked on the line belongs to this product (its own or its main item's stock)
    if (own && target.factor.eq(1) && tracked.has(target.productId) && !input.lines[i]?.serials?.length) throw new AppError(`${target.name}: pick the serial / IMEI of each unit sold`, undefined, "STOCK");
    // split across batches: only on the item's own stock, one for one (a cut item draws × factor from another product), never with serials
    const picks = own && target.factor.eq(1) && !input.lines[i]?.serials?.length ? (input.lines[i]?.batches ?? []) : [];
    if (picks.length) {
      const sum = picks.reduce((a, p) => a.plus(p.qty), new Decimal(0));
      if (!sum.eq(new Decimal(l.quantity))) throw new AppError(`${target.name}: the batches add up to ${sum.toString()}, the line is ${new Decimal(l.quantity).toString()} — select the batches again`, undefined, "STOCK");
      if (picks.length > 1) split.push(i + 1);
    }
    await issueStock(tx, { businessId: bid, locationId: input.locationId, variationId: target.variationId, productId: target.productId, type: "sale", qty: new Decimal(l.quantity).mul(target.factor).toDecimalPlaces(4).toString(), layerId: own && !picks.length ? input.lines[i]?.layerId ?? null : null, documentId: docId, documentLineId: lineIds[i]!, movedAt: at, createdBy: session.user.id, allowNegative, skipExpired: true,
      // serialised units (IMEIs) leave by number; only on the item's own stock — a cut-to-order item has none
      serials: own && target.factor.eq(1) ? input.lines[i]?.serials : undefined,
      picks: picks.length ? picks : undefined });
    const serials = own && target.factor.eq(1) && input.lines[i]?.serials?.length ? input.lines[i]!.serials!.map(normaliseSerial) : null;
    // one batch (picked, or a split of one) is remembered on the line; a split across several is in the bill's meta
    const picked = own && !serials ? (picks.length === 1 ? picks[0]!.layerId : picks.length ? null : input.lines[i]?.layerId ?? null) : null;
    await tx.update(s.documentLines).set({ ...(await lotsForLine(tx, lineIds[i]!)), note: l.note ?? null, ...(serials ? { serialNumbers: serials } : {}), ...(picked ? { layerId: picked } : {}) }).where(eq(s.documentLines.id, lineIds[i]!));
    if (allowNegative) belowZero.add(`${target.variationId}:${target.name}`);
  }
  await tx.execute(sql`update documents set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('batchSplit', ${JSON.stringify(split)}::jsonb)
    where id = ${docId} and (${split.length > 0} or meta ? 'batchSplit')`);
  // overselling is allowed, but the person billing should hear that stock is now short (shown after the save)
  const warnings: string[] = [];
  if (!belowZero.size) return warnings;
  // one read for every line's item (the bill-number row is still locked while this transaction runs)
  const keys = [...belowZero].map((key) => { const [vid, ...rest] = key.split(":"); return { vid: Number(vid), name: rest.join(":") }; });
  const levels = await tx.select({ v: s.stockLevels.variationId, q: s.stockLevels.qtyOnHand }).from(s.stockLevels)
    .where(and(inArray(s.stockLevels.variationId, keys.map((k) => k.vid)), eq(s.stockLevels.locationId, input.locationId)));
  const qtyOf = new Map(levels.map((lv) => [Number(lv.v), lv.q]));
  for (const k of keys) {
    const q = qtyOf.get(k.vid);
    if (q != null && new Decimal(q).lt(0)) warnings.push(`${k.name}: stock is now ${new Decimal(q).toDecimalPlaces(4).toString()}`);
  }
  return warnings;
}

/**
 * Payment methods / accounts must belong to this business (ids come from the client). `locationId` = the branch the money
 * is taken or paid in: a branch with its own payment accounts (lib/payments/branch-accounts.ts) gets its own account as
 * the returned row's defaultAccountId, and a method it does not use or another branch's account is refused.
 */
export async function paymentMethodsFor(tx: Tx, bid: number, payments: SaleInput["payments"], opts: { locationId: number | null | undefined; looseAccount?: boolean; strict?: boolean; /** the money itself decides the account (paid online, held for investors, an old entry kept as it was) */ anyBranch?: boolean }) {
  if (!payments.length) return [];
  const rows = await tx.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, code: s.paymentMethods.code, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId }).from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.businessId, bid), inArray(s.paymentMethods.id, payments.map((p) => p.paymentMethodId))));
  if (payments.some((p) => !rows.find((m) => m.id === p.paymentMethodId))) throw new AppError("Unknown payment method", "payments");
  // points are never picked like money: loyalty-pay.ts takes them, with its own checks, and gives them back as points
  if (rows.some((m) => m.kind === "loyalty")) throw new AppError("Points can't be picked here. Choose how the money is paid", "payments");
  const setups = opts.anyBranch ? [] : await branchSetups(tx, bid);
  const here = setups.find((b) => b.id === Number(opts.locationId));
  if (here) for (const m of rows) {
    const rule = branchRule(here.setup, m.id);
    if (rule?.off && m.kind !== "credit") throw new AppError(`${here.name} does not use ${m.name}. Pick another way to pay`);
    if (rule?.accountId) m.defaultAccountId = Number(rule.accountId);
  }
  const open = (a: { id: number; locationId: number | null }, usual: number | null) =>
    accountOpenTo(a, opts.locationId, { here: !!here, there: setups.some((b) => b.id === Number(a.locationId)) }, usual);
  // money must land in an account: a method with no default account (UPI, Card, …) and none picked would sit in
  // "Cash / bank (no account picked)" in the books. Nothing picked ("Usual account") means the business's only account
  // that fits the method — callers fall back to the returned row's defaultAccountId, so it is filled in here; with none
  // or several that fit, the money is refused until one is picked. Only bills (POS, tablet, kitchen orders — they must
  // never refuse a sale) and money that names its own accounts pass `looseAccount`. No field on the error: forms toast a
  // CONFLICT message, and not every money form shows an accountId field error.
  if (!opts.looseAccount) {
    const loose = rows.filter((m) => m.kind !== "credit" && m.defaultAccountId == null && payments.some((p) => p.paymentMethodId === m.id && p.accountId == null));
    if (loose.length) {
      const accounts = (await tx.select({ id: s.paymentAccounts.id, locationId: s.paymentAccounts.locationId, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name })
        .from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId))
        .where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)))).filter((a) => open(a, null));
      for (const m of loose) {
        const fit = getAccountsForMethod(m, accounts);
        if (opts.strict || fit.length !== 1) throw new AppError(`Pick the account the ${m.name} money goes into (or set a default account for ${m.name} in Settings › ${here ? "Branch payment accounts" : "Payment methods"})`);
        m.defaultAccountId = fit[0]!.id;
      }
    }
  }
  const accountIds = [...new Set(payments.map((p) => p.accountId).filter((v): v is number => v != null))];
  if (accountIds.length) {
    const ok = await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, locationId: s.paymentAccounts.locationId }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, bid), inArray(s.paymentAccounts.id, accountIds)));
    if (ok.length !== accountIds.length) throw new AppError("Unknown payment account", "payments");
    for (const a of ok) if (!open(a, rows.some((m) => m.defaultAccountId === a.id) ? a.id : null)) throw new AppError(`${a.name} belongs to another branch. Pick one of this branch's accounts`);
  }
  return rows;
}
/** A module's money (repair, rental, used phones): every non-credit line must end in an account (paymentMethodsFor). */
export async function requireAccounts(tx: Tx, bid: number, locationId: number | null | undefined, lines: Array<{ paymentMethodId: number | null | undefined; accountId?: number | null }>) {
  const ps = lines.filter((l): l is { paymentMethodId: number; accountId?: number | null } => !!l.paymentMethodId);
  // strict: these callers post with their own method lookup, so an account filled in here would not reach the payment
  if (ps.length) await paymentMethodsFor(tx, bid, ps.map((l) => ({ paymentMethodId: l.paymentMethodId, accountId: l.accountId ?? null, amount: 1, referenceNo: null, tendered: null })), { locationId, strict: true });
}
/**
 * Record money received against a document: 'credit' methods are skipped, each payment is capped at what is still due
 * (total − advance), refreshes paid_total. Returns change to give and the amount still due.
 */
export async function postPayments(tx: Tx, session: Session, docId: number, header: { locationId: number; contactId: number; laneId?: number | null; tripId?: number | null }, payments: SaleInput["payments"], methodRows: Awaited<ReturnType<typeof paymentMethodsFor>>, grandTotal: string, at: Date, registerId: number | null, advancePaid: Decimal.Value = 0) {
  const bid = session.business!.id; let change = new Decimal(0);
  await assertAccountsMine(tx, session, payments.map((p) => p.accountId));
  let remaining = Decimal.max(new Decimal(grandTotal).minus(advancePaid), 0);
  for (const p of payments) {
    const m = methodRows.find((k) => k.id === p.paymentMethodId);
    if (m?.kind === "credit") continue;   // 'Credit' = on account, not money
    // money is taken in whole cents (review L4); whatever was handed over beyond what the bill still needs goes back as
    // change, worked out from the amount actually recorded (review L7) — an over-keyed amount is not lost in the cap
    const amt = Decimal.min(new Decimal(p.amount).toDecimalPlaces(2), remaining);
    const given = new Decimal(p.tendered ?? p.amount).toDecimalPlaces(2);
    if (given.gt(Decimal.max(amt, 0))) change = change.plus(given.minus(Decimal.max(amt, 0)));
    if (amt.lte(0)) continue;
    const accountId = p.accountId ?? m?.defaultAccountId ?? null;
    const [pay] = await tx.insert(s.payments).values({ businessId: bid, locationId: header.locationId, contactId: header.contactId, direction: "in", paymentMethodId: p.paymentMethodId, accountId, amount: amt.toString(), paidAt: at, referenceNo: p.referenceNo, cashRegisterId: registerId, laneId: header.laneId ?? null, tripId: header.tripId ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: pay!.id, documentId: docId, amount: amt.toString() });
    remaining = remaining.minus(amt);
  }
  await refreshPaid(tx, docId);
  return { change: change.toFixed(2), due: remaining.toFixed(2) };
}

/** Create or finalise a sale on the caller's transaction. Permission checks for the entry point are the caller's job. */
/**
 * Sign a final bill for ZATCA Phase 2 (pre-flight check, then into the EGS chain; a job reports / clears it). No-op when
 * Phase 2 is off. saveSaleTx calls it; a caller that passes `signLater` calls it once the bill's money is in place.
 */
export async function signSaleTx(tx: Tx, session: Session, docId: number) {
  const bid = session.business!.id;
  if (zatcaPhase2On(session.business)) { await assertZatcaReady(tx, bid, docId); await zatcaSignTx(tx, bid, docId, session.user.id); }
}

/**
 * `opts.unnumbered`: a new final bill that is merged into another in the same transaction takes no number (no gap in the register).
 * `opts.signLater`: don't sign for ZATCA yet — the caller moves money onto the bill first (an order's deposit, whose
 * advance invoice the bill must deduct — docs/36 Phase B2) and then calls signSaleTx.
 * `opts.points`: loyalty points the customer pays with (modules/loyalty.md §6): checked here, and part of what is paid.
 * `opts.walkInMayOwe`: the walk-in customer's bill may be left unpaid (only an order's bill, when the shop allows it).
 * `opts.together`: these points are this bill's part of points used on several bills at once (a repair batch).
 */
export async function saveSaleTx(tx: Tx, session: Session, input: SaleInput, opts: { unnumbered?: boolean; signLater?: boolean; points?: number; together?: PointsTogether; /** an order whose walk-in may owe (Settings › Accepting orders) */ walkInMayOwe?: boolean } = {}) {
  const bid = session.business!.id;
  if (input.id && input.status === "final") {
    const [cur] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")));
    if (cur?.status === "final") return editFinalSaleTx(tx, session, input);
  }
  const dup = await findByClientKey(tx, bid, "sale", input.clientKey);
  // The same cart already went through (double tap / retry after a lost response): hand back that bill. A parked copy
  // being billed now is the one case that must continue — it is the same document, addressed by id.
  if (dup && !(input.id === dup.id && dup.status === "draft")) {
    return { id: dup.id, docNo: dup.docNo, grandTotal: dup.grandTotal, change: "0.00", due: Decimal.max(new Decimal(dup.grandTotal).minus(dup.paidTotal), 0).toFixed(2), status: dup.status as "draft" | "final", tokenNo: dup.tokenNo, registerId: null as number | null, contactId: dup.contactId!, wallet: "0.00", warnings: [] as string[] };
  }
  const keyMeta = input.clientKey ? { clientKey: input.clientKey } : {};
  // The counter bills a parked back-office draft: the POS cart has no shipping / other charges / reference / notes /
  // date fields, so what the draft already carries stays on the bill (otherwise the total collected ≠ the total shown).
  if (input.id && input.subType === "pos") {
    const [draft] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "draft"))).for("update");
    if (draft && draft.subType === "invoice") input = {
      ...input,
      shippingCharges: input.shippingCharges || Number(draft.shippingCharges), otherCharges: input.otherCharges.length ? input.otherCharges : (draft.otherCharges ?? []).map((c) => ({ label: c.label, amount: Number(c.amount) })),
      referenceNo: input.referenceNo ?? draft.referenceNo, notes: input.notes ?? draft.notes,
    };
  }
  const { lines, totals, header, contact, at, isKitchenOrder, margins } = await buildSale(tx, session, input);
  // billing a parked draft updates it in place (no insertDocument), so the closed-period check is made here too
  if (input.status === "final") await assertOpenPeriod(tx, bid, at, { id: input.locationId });
  if (input.status === "final") await assertUsedMinPrice(tx, session, input.lines, lines);
  if (input.status === "final") await assertUsedIdProof(tx, session, input.lines);
  const methodRows = await paymentMethodsFor(tx, bid, input.payments, { locationId: header.locationId, looseAccount: true });
  // Wallet: counts as already paid (like an order's advance) — capped at what the customer holds and what the bill needs.
  const wallet = input.status === "final" && input.walletAmount > 0 && !contact.isDefault
    ? Decimal.min(new Decimal(input.walletAmount), await spendableWallet(tx, contact.id), Decimal.max(new Decimal(totals.grandTotal).minus(input.advancePaid || 0), 0))
    : new Decimal(0);
  const held = new Decimal(input.advancePaid || 0).plus(wallet);
  // points pay part of what is left after the advance; the money covers the rest
  const together = opts.together;
  const points = input.status === "final" && opts.points
    ? await checkPointsTx(tx, session, { contactId: contact.id, points: opts.points, due: Decimal.max(new Decimal(totals.grandTotal).minus(together ? Decimal.min(held, together.advance) : held), 0), total: totals.grandTotal, spentBefore: together?.spentBefore })
    : null;
  if (points && together) points.value = together.value;
  if (points && held.plus(points.value).gt(new Decimal(totals.grandTotal).plus(0.005))) throw new AppError("The points and the money come to more than the bill", "points");
  const prepaid = held.plus(points?.value ?? 0);
  const paying = input.payments.reduce((a, p) => {
    const m = methodRows.find((k) => k.id === p.paymentMethodId);
    return m?.kind === "credit" ? a : a.plus(p.amount);
  }, prepaid);
  const due = Decimal.max(new Decimal(totals.grandTotal).minus(paying), 0);
  let creditWarning: string | null = null;
  if (input.status === "final" && due.gt(0.005)) {
    if (contact.isDefault && !opts.walkInMayOwe) throw new AppError("Walk-in customers must pay in full", "payments");
    if (!can(session, "sale.credit_sale")) throw new AppError("You need permission: sale.credit_sale (credit sale)");
    if (contact.creditLimit != null) {
      const outstanding = await customerOutstanding(tx, contact.id);
      if (outstanding.plus(due).gt(contact.creditLimit)) {
        if (!can(session, "sale.credit_limit_override")) throw new AppError(`Credit limit exceeded: outstanding ${outstanding.toFixed(2)} + this ${due.toFixed(2)} > limit ${Number(contact.creditLimit).toFixed(2)}`, undefined, "CREDIT_LIMIT");
        // allowed by the override, but said out loud after the save
        creditWarning = `${contact.displayName} is over the credit limit: owes ${outstanding.plus(due).toFixed(2)}, limit ${Number(contact.creditLimit).toFixed(2)}`;
      }
    }
  }
  assertDiscountLimit(session, lines, totals);

  let tokenNo: string | null = input.fromOrder?.tokenNo ?? null;
  if (input.status === "final" && isKitchenOrder && !input.fromOrder) {
    tokenNo = await nextToken(tx, bid, input.locationId);
  }

  // Counter money (POS sale or an order billed at the counter) belongs to the cashier's open register.
  const final = input.status === "final";
  const counter = input.subType === "pos" || input.fromOrder != null;
  const reg = final && (counter || input.atCounter) ? await openRegisterFor(tx, session.user.id) : null;
  // "Register must be open" holds on a phone too when counter staff take money there (they used to do it on the POS).
  const needsRegister = counter || (input.atCounter && input.payments.length > 0 && can(session, "pos.access"));
  if (final && needsRegister && !reg && posSetting(session, "require_register") === true) throw new AppError("Open your cash register before billing", undefined, "CONFLICT");
  const registerId = reg?.id ?? null;
  const delivered = final && input.deliverNow ? { deliveryStatus: "delivered", deliveredAt: at } : {};

  // Lane / trip come from the browser: both must be this business's, and a trip may only be stamped by the rep
  // running it, or a bill could be filed against someone else's round.
  if (input.laneId != null && !(await tx.select({ id: s.lanes.id }).from(s.lanes).where(and(eq(s.lanes.id, input.laneId), eq(s.lanes.businessId, bid), isNull(s.lanes.deletedAt))))[0]) throw new AppError("Unknown lane", "laneId");
  if (input.tripId != null) {
    const [t] = await tx.select({ id: s.trips.id, laneId: s.trips.laneId, repUserId: s.trips.repUserId, status: s.trips.status }).from(s.trips).where(and(eq(s.trips.id, input.tripId), eq(s.trips.businessId, bid)));
    if (!t || t.repUserId !== session.user.id || t.status !== "in_progress") throw new AppError("That trip is not yours or has ended", "tripId");
    if (input.laneId != null && t.laneId !== input.laneId) throw new AppError("That trip is on a different lane", "tripId");
  }

  let docId: number; let docNo: string | null; let lineIds: number[];
  if (input.id) {
    // Row lock: two "Bill" taps on the same parked sale must not both post stock and payments.
    const [existing] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"))).for("update");
    if (!existing || existing.status !== "draft") throw new AppError("Only drafts can be changed — this sale was already billed or removed");
    // a parked bill of another shop stays there: only someone of that shop can bill or move it
    assertMyLocation(session, existing.locationId, "This parked bill belongs to another shop");
    await tx.delete(s.documentLines).where(eq(s.documentLines.documentId, input.id));
    docId = input.id;
    docNo = input.status === "final" ? await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "sale", fyStartMonth: session.business!.fyStartMonth ?? 4 }) : existing.docNo;
    const originalSource = existing.source ?? (existing.subType === "pos" ? "pos" : "invoice");
    await tx.update(s.documents).set({
      ...header,
      ...totals,
      source: originalSource,
      subType: input.subType,
      status: input.status,
      tokenNo: tokenNo ?? existing.tokenNo,
      docNo,
      finalisedAt: input.status === "final" ? at : null,
      updatedAt: new Date(),
      ...delivered,
      ...(reg || input.clientKey ? { meta: sql`${s.documents.meta} || ${JSON.stringify({ ...keyMeta, ...(reg ? { registerId: reg.id } : {}) })}::jsonb` } : {}),
    }).where(and(eq(s.documents.id, docId), eq(s.documents.status, "draft")));
    lineIds = await insertLines(tx, bid, docId, lines);
  } else {
    const d = await insertDocument(tx, session, {
      type: "sale",
      status: input.status,
      docType: input.status === "final" && !opts.unnumbered ? "sale" : undefined,
      header: {
        ...header,
        tokenNo,
        ...(input.fromOrder ? { parentId: input.fromOrder.id, kitchenStatus: input.fromOrder.kitchenStatus } : {}),
        finalisedAt: input.status === "final" ? at : null,
        ...delivered,
        ...(reg || input.clientKey ? { meta: { ...keyMeta, ...(reg ? { registerId: reg.id } : {}) } } : {}),
      },
      lines,
      totals
    });
    docId = d.id; docNo = d.docNo; lineIds = d.lineIds;
  }
  await saveMarginLines(tx, bid, docId, lineIds, margins);
  let change = "0.00", dueOut = totals.grandTotal;
  const warnings: string[] = creditWarning ? [creditWarning] : [];
  if (final) {
    warnings.push(...(await postStock(tx, session, docId, lineIds, lines, input, at)));
    if (points) await spendPointsTx(tx, session, { documentId: docId, contactId: header.contactId, locationId: input.locationId, points: points.points, value: points.value, at });
    const pr = await postPayments(tx, session, docId, { locationId: input.locationId, contactId: header.contactId, laneId: header.laneId, tripId: header.tripId }, input.payments, methodRows, totals.grandTotal, at, registerId, prepaid);
    change = pr.change; dueOut = pr.due;
    // Billed on a running round: that shop has been called on, the same as taking money there (trips.collectAtStop).
    // A stop already skipped or visited keeps what it says; the GPS of the bill becomes the visit's if it had none.
    if (header.tripId != null && header.contactId != null) {
      await tx.update(s.tripStops).set({
        status: "visited", arrivedAt: sql`coalesce(${s.tripStops.arrivedAt}, ${at.toISOString()}::timestamptz)`, leftAt: at,
        latitude: sql`coalesce(${s.tripStops.latitude}, ${input.geoLatitude == null ? null : String(input.geoLatitude)}::numeric)`,
        longitude: sql`coalesce(${s.tripStops.longitude}, ${input.geoLongitude == null ? null : String(input.geoLongitude)}::numeric)`,
      }).where(and(eq(s.tripStops.tripId, header.tripId), eq(s.tripStops.contactId, header.contactId), eq(s.tripStops.status, "pending")));
    }
    if (wallet.gt(0)) {
      const used = await spendWallet(tx, header.contactId, docId, wallet, "customer", input.walletPrefer);
      await refreshPaid(tx, docId);
      // an order's advance is moved on by the caller; anything the wallet could not cover stays due
      dueOut = Decimal.max(new Decimal(pr.due).plus(wallet.minus(used)), 0).toFixed(2);
    }
    if (isKitchenOrder && !input.fromOrder && !input.deliverNow) await sendToKitchen(tx, docId, bid, input.locationId, session.user.id);
    await syncDocumentCommissions(tx, session, docId);
    // Saudi Arabia, ZATCA Phase 2: signed into the EGS chain now (the bill prints the Phase 2 QR); a job reports / clears it
    if (!opts.unnumbered && !opts.signLater) await signSaleTx(tx, session, docId);
    // docs/33 §4.2: the print template versions this bill prints with, frozen now (a later edit never changes it)
    await freezePrintChoice(tx, bid, docId, input.locationId ?? null);
    // UAE: a B2B bill goes to the business's ASP as PINT AE (a job; nothing waits on the network here)
    if (!opts.unnumbered) await queueAspTx(tx, session.business, docId);
    // docs/30 §3: ask for feedback — a used device sold gets its own request, an ordinary bill the "Any bill" one
    // (repair and rental bills are asked by their own services when the job is delivered / the rental comes back)
    if (input.subType !== "repair" && input.subType !== "rental" && session.business!.enabledModules?.feedback) await saleFeedbackTx(tx, session, docId);
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: docId, action: input.status === "final" ? "finalised" : input.id ? "draft_updated" : "draft_created", changes: { docNo, grandTotal: totals.grandTotal } });
  return { id: docId, docNo, grandTotal: totals.grandTotal, change, due: dueOut, status: input.status, tokenNo, registerId, contactId: header.contactId, wallet: wallet.toFixed(2),
    /** Allowed but worth saying: over the credit limit (with the override), items now below zero stock. */
    warnings };
}

/**
 * GST margin scheme (modules/used-devices.md §Tax, CGST rule 32(5)): a line selling a used phone whose serial carries
 * `margin_scheme` is taxed on max(0, price − the price paid to the seller) only, at the line's own rates. The line keeps
 * its price; its tax, price without tax and breakup are recomputed. Lines without such a serial are left as they are.
 * Returns what saveMarginLines records once the lines have ids.
 */
type MarginRow = { index: number; serialId: number; buyPrice: string; salePrice: string; margin: string; taxable: string; tax: string };
async function applyMarginScheme(tx: Tx, bid: number, input: SaleInput["lines"], lines: Array<Awaited<ReturnType<typeof computeLine>>>): Promise<MarginRow[]> {
  const wanted = input.flatMap((l, i) => (l.serials ?? []).map((n) => ({ n: normaliseSerial(n), i })));
  if (!wanted.length) return [];
  const nums = wanted.map((w) => w.n);
  const rows = await tx.execute<{ id: number; n: string; n2: string | null; buy: string }>(sql`
    select ps.id::int as id, ps.serial_number as n, ps.serial_2 as n2, u.buy_price::text as buy from product_serials ps join used_device_details u on u.serial_id = ps.id
     where ps.business_id = ${bid} and u.business_id = ${bid} and ps.margin_scheme and (ps.serial_number in ${nums} or ps.serial_2 in ${nums})`);
  if (!rows.length) return [];
  const out: MarginRow[] = [];
  for (const [i, l] of lines.entries()) {
    const mine = wanted.filter((w) => w.i === i).map((w) => rows.find((r) => r.n === w.n || r.n2 === w.n));
    const hit = mine.find(Boolean);
    if (!hit) continue;
    if (mine.length !== 1 || !new Decimal(l.quantity).eq(1)) throw new AppError(`Line ${l.lineNo}: a margin-scheme phone goes on its own line, qty 1`, "lines");
    const before = new Decimal(l.unitPriceBeforeDiscount);
    const disc = l.lineDiscountType === "percentage" ? before.mul(l.lineDiscountValue).div(100) : new Decimal(l.lineDiscountValue);
    const price = Decimal.max(before.minus(disc), 0);
    const m = marginBreakup(price.toString(), hit.buy, input[i]!.priceMode, l.taxBreakup.map((c) => ({ component: c.component, rate: c.rate })));
    const s4 = (v: Decimal.Value) => new Decimal(v).toDecimalPlaces(4).toString();
    Object.assign(l, {
      unitPriceExc: s4(m.taxableExc), unitTax: s4(m.taxTotal), unitPriceInc: s4(m.priceInc),
      lineTotal: s4(m.priceInc), lineTax: s4(m.taxTotal), lineExc: s4(m.taxableExc),
      taxBreakup: m.components.map((c) => ({ ...c, amount: s4(c.amount) })),
    });
    out.push({ index: i, serialId: Number(hit.id), buyPrice: s4(hit.buy), salePrice: s4(price), margin: m.margin, taxable: s4(m.taxable), tax: s4(m.taxTotal) });
  }
  return out;
}
async function saveMarginLines(tx: Tx, bid: number, docId: number, lineIds: number[], margins: MarginRow[]) {
  if (!margins.length) return;
  await tx.insert(s.usedMarginLines).values(margins.map((m) => ({ documentLineId: lineIds[m.index]!, businessId: bid, documentId: docId, serialId: m.serialId, buyPrice: m.buyPrice, salePrice: m.salePrice, margin: m.margin, taxable: m.taxable, tax: m.tax })));
}

/**
 * Settings › Used devices › "Seller's ID proof is required": a used phone can't be billed until a photo of the
 * seller's ID (attachment kind `id_proof` on the phone) is saved. Only checked when the module is on.
 */
async function assertUsedIdProof(tx: Tx, session: Session, input: SaleInput["lines"]) {
  if (!session.business!.enabledModules?.used_devices || !usedDeviceSettings(session.business!.settings).idRequired) return;
  const nums = input.flatMap((l) => (l.serials ?? []).map(normaliseSerial));
  if (!nums.length) return;
  const bid = session.business!.id;
  const [miss] = await tx.execute<{ n: string }>(sql`
    select ps.serial_number as n from product_serials ps join used_device_details u on u.serial_id = ps.id
     where ps.business_id = ${bid} and u.business_id = ${bid} and (ps.serial_number in ${nums} or ps.serial_2 in ${nums})
       -- a listed phone already passed the photo check when it was listed (setListedTx); phones bought before photos existed stay sellable
       and not u.listed
       and not exists (select 1 from attachments a where a.business_id = ${bid} and a.entity = 'used_device' and a.entity_id = ps.id and a.kind = 'id_proof' and a.deleted_at is null)
     limit 1`);
  if (miss) throw new AppError(`IMEI ${miss.n}: save a photo of the seller's ID proof on the phone's page before selling it`, "lines");
}

/**
 * modules/used-devices.md §Sell: a used phone sold under its minimum price needs `used_devices.sell_below_min`. Read
 * from the phone's IMEI on the line (the POS IMEI scan puts it there); compared on the tax-inclusive unit price.
 */
async function assertUsedMinPrice(tx: Tx, session: Session, input: SaleInput["lines"], computed: Array<{ unitPriceInc: string }>) {
  if (can(session, "used_devices.sell_below_min")) return;
  const wanted = input.flatMap((l, i) => (l.serials ?? []).map((n) => ({ n: normaliseSerial(n), i })));
  if (!wanted.length) return;
  const rows = await tx.execute<{ n: string; n2: string | null; min: string }>(sql`
    select ps.serial_number as n, ps.serial_2 as n2, d.min_price::text as min from product_serials ps join used_device_details d on d.serial_id = ps.id
     where ps.business_id = ${session.business!.id} and d.min_price is not null
       and (ps.serial_number in ${wanted.map((w) => w.n)} or ps.serial_2 in ${wanted.map((w) => w.n)})`);
  for (const w of wanted) {
    const r = rows.find((x) => x.n === w.n || x.n2 === w.n);
    if (r && new Decimal(computed[w.i]!.unitPriceInc).lt(new Decimal(r.min).minus(0.005)))
      throw new AppError(`IMEI ${w.n}: the lowest price for this used device is ${new Decimal(r.min).toFixed(2)} — selling below it needs permission (used_devices.sell_below_min)`, "lines");
  }
}

/** Cancel a sale: stock back, payments voided. Caller checks `sale.cancel`. */
export async function cancelSaleTx(tx: Tx, session: Session, id: number, reason: string | null, money: ReleaseMode = "refund") {
  const bid = session.business!.id;
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"))).for("update");
  if (!d || d.status === "cancelled") throw new AppError("Not found or already cancelled");
  // a bill of another shop can't be cancelled from here (ids come from the client)
  assertMyLocation(session, d.locationId, "Not found or already cancelled");
  if (d.status === "final") await assertOpenPeriod(tx, bid, d.docDate);
  if (d.status === "final") await assertNotWithZatca(tx, d.id);
  const ret = await tx.select({ n: sql<number>`count(*)` }).from(s.documents).where(and(eq(s.documents.parentId, id), eq(s.documents.type, "sale_return"), sql`status <> 'cancelled'`));
  if (Number(ret[0]?.n) > 0) throw new AppError("This invoice has returns — cancel those first");
  if (await hasTakenBackParts(tx, bid, id)) throw new AppError("A part of this bill was taken back into stock — cancel that stock adjustment first", undefined, "CONFLICT");
  if (d.status === "final") {
    await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
    await unmakeForSale(tx, session, id, "Bill cancelled");
  }
  const walkIn = d.contactId ? (await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId)))[0]?.isDefault ?? true : true;
  const { refunded, applied, kept } = await releaseDocumentPayments(tx, { id, contactId: d.contactId }, money, walkIn, session);
  await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: reason, paidTotal: "0", paymentStatus: "due" }).where(eq(s.documents.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: id, action: "cancelled", changes: { reason, money, refunded, applied, kept } });
  // Bill raised from an order: the order goes with it — off the board, the queue and the station screens (its tickets hang off the order).
  // A merged invoice (sale-merge.ts) also carries the orders of the invoices merged into it: they point at it by parent_id.
  const orders = await tx.select({ id: s.documents.id }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"), sql`${s.documents.status} <> 'cancelled'`,
    d.parentId ? sql`(${s.documents.id} = ${d.parentId} or ${s.documents.parentId} = ${id})` : eq(s.documents.parentId, id))).for("update");
  for (const order of orders) {
    await voidOrderTickets(tx, order.id, reason ?? "Bill cancelled", session.user.id);
    await tx.update(s.documents).set({ status: "cancelled", kitchenStatus: "voided", paidTotal: "0", paymentStatus: "due", cancelledAt: new Date(), cancelledReason: reason ?? "Bill cancelled" }).where(eq(s.documents.id, order.id));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sales_order", entityId: order.id, action: "cancelled", changes: { reason, viaInvoice: id } });
  }
  await syncDocumentCommissions(tx, session, id); // commission earned on it is reversed
  return d;
}

/**
 * Cancel money on a document: its allocations are removed; a payment that paid only this document is handed back by a
 * mirror refund payment today (reversePaymentsTx — the original is never deleted, so closed registers and locked
 * months stay as they were). A payment shared with other documents (settle-contact) stays — the freed part becomes the
 * customer's unallocated advance.
 */
export async function voidDocumentPayments(tx: Tx, documentId: number, session: Session): Promise<string> {
  await putPointsBack(tx, documentId, session);
  // Taken from the wallet (an earlier advance) → back to the wallet, never deleted with this document.
  const fromWallet = await walletPaymentIds(tx, documentId);
  const allocs = await tx.delete(s.paymentAllocations).where(and(eq(s.paymentAllocations.documentId, documentId), MONEY_ONLY)).returning({ paymentId: s.paymentAllocations.paymentId, amount: s.paymentAllocations.amount });
  if (!allocs.length) return "0.00";
  const ids = [...new Set(allocs.map((a) => a.paymentId))];
  const shared = new Set((await tx.select({ paymentId: s.paymentAllocations.paymentId }).from(s.paymentAllocations).where(inArray(s.paymentAllocations.paymentId, ids))).map((r) => r.paymentId));
  // only a payment made for this document alone (all of it used here) is voided; a part-used advance keeps the rest
  const whole = new Set((await tx.select({ id: s.payments.id, amount: s.payments.amount, opening: s.payments.openingAmount }).from(s.payments).where(inArray(s.payments.id, ids)))
    .filter((p) => new Decimal(p.amount).minus(p.opening).minus(allocs.filter((a) => a.paymentId === p.id).reduce((x, a) => x.plus(a.amount), new Decimal(0))).abs().lte(0.004)).map((p) => p.id));
  const sole = ids.filter((id) => !shared.has(id) && !fromWallet.has(id) && whole.has(id));
  // money that was an advance (an order's deposit with an advance tax invoice) leaves → a credit note against that invoice
  if (sole.length) await refundVoidedAdvancesTx(tx, session, sole);
  if (sole.length) {
    const back = new Map(sole.map((id) => [id, allocs.filter((a) => a.paymentId === id).reduce((x, a) => x.plus(a.amount), new Decimal(0))]));
    const [doc] = await tx.select({ docNo: s.documents.docNo }).from(s.documents).where(eq(s.documents.id, documentId));
    await reversePaymentsTx(tx, session, documentId, back, `Refund — ${doc?.docNo ?? `#${documentId}`} cancelled`);
  }
  // what really went back: only the voided payments — a shared / wallet / part-used one stays with the customer
  return allocs.filter((a) => sole.includes(a.paymentId)).reduce((x, a) => x.plus(a.amount), new Decimal(0)).toFixed(2);
}

/**
 * Use the customer's points on what is still owed on a billed sale (modules/loyalty.md §6a, §6c). The caller checks who may.
 * Not on a rental's bill: a rental gives its money back in its own way.
 */
export async function payBillPointsTx(tx: Tx, session: Session, saleId: number, points: number, at: Date) {
  const bid = session.business!.id;
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, saleId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
  if (!d?.contactId) throw new AppError("Invoice not found");
  if (d.subType === "rental") throw new AppError("Points can't be used on a rental's bill", "points");
  const due = new Decimal(d.grandTotal).minus(d.paidTotal);
  if (due.lte(0.004)) throw new AppError("Nothing is owed on this bill", "points", "CONFLICT");
  await assertOpenPeriod(tx, bid, at, { id: d.locationId });
  const p = await checkPointsTx(tx, session, { contactId: d.contactId, points, due, total: d.grandTotal, used: (await pointsOnBill(tx, bid, d.id)).value });
  await spendPointsTx(tx, session, { documentId: d.id, contactId: d.contactId, locationId: d.locationId, points: p.points, value: p.value, at });
  await refreshPaid(tx, d.id);
  await syncDocumentCommissions(tx, session, d.id); // the part paid with points earns none
  return { ...p, docNo: d.docNo, due: Decimal.max(due.minus(p.value), 0) };
}

/** Allocations of money only: points that paid a document are handled by putPointsBack. */
const MONEY_ONLY = sql`not exists (select 1 from payments lp join payment_methods lm on lm.id = lp.payment_method_id where lp.id = ${s.paymentAllocations.paymentId} and lm.kind = 'loyalty')`;

/** Loyalty points that paid this document go back as points, whatever is chosen for the money. Returns their value. */
async function putPointsBack(tx: Tx, documentId: number, session: Session): Promise<Decimal> {
  const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId, amount: s.paymentAllocations.amount }).from(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, documentId));
  const points = await pointsPaymentIds(tx, allocs.map((a) => a.paymentId));
  const back = new Map(allocs.filter((a) => points.has(a.paymentId)).map((a) => [a.paymentId, new Decimal(a.amount)]));
  if (!back.size) return new Decimal(0);
  await tx.delete(s.paymentAllocations).where(and(eq(s.paymentAllocations.documentId, documentId), inArray(s.paymentAllocations.paymentId, [...back.keys()])));
  const [doc] = await tx.select({ docNo: s.documents.docNo }).from(s.documents).where(eq(s.documents.id, documentId));
  await reversePaymentsTx(tx, session, documentId, back, `${doc?.docNo ?? `#${documentId}`} cancelled`);
  return [...back.values()].reduce((a, v) => a.plus(v), new Decimal(0));
}

/** What happens to the money on an invoice that is cancelled: handed back, kept as the customer's advance, or set against their other open invoices. */
export type ReleaseMode = "refund" | "advance" | "apply";

/**
 * Take an invoice's payments off it. `refund` voids the payments that paid only this invoice (the money went back);
 * `advance` leaves them with the customer unallocated — their balance already reads it as credit, because balances
 * come from documents and payments, not allocations; `apply` does the same, then sets the freed money against their
 * other open invoices oldest-first. A walk-in has no account, so only a refund is possible. Points always go back as points.
 */
export async function releaseDocumentPayments(tx: Tx, doc: { id: number; contactId: number | null; type?: "sale" | "purchase" }, mode: ReleaseMode, walkIn: boolean, session: Session) {
  const paid = await tx.select({ amount: sql<string>`coalesce(sum(${s.paymentAllocations.amount}), 0)` }).from(s.paymentAllocations).where(and(eq(s.paymentAllocations.documentId, doc.id), MONEY_ONLY));
  const total = new Decimal(paid[0]?.amount ?? 0);
  if (mode === "refund" || total.lte(0.005)) return { refunded: await voidDocumentPayments(tx, doc.id, session), applied: "0.00", kept: "0.00" };
  if (walkIn || !doc.contactId) throw new AppError(doc.type === "purchase" ? "This purchase has no supplier — the money can only be refunded" : "A walk-in customer has no account — the money can only be refunded");
  await putPointsBack(tx, doc.id, session);
  const freed = await tx.delete(s.paymentAllocations).where(and(eq(s.paymentAllocations.documentId, doc.id), MONEY_ONLY)).returning({ paymentId: s.paymentAllocations.paymentId });
  const applied = mode === "apply" ? await applyUnallocated(tx, doc.contactId, [...new Set(freed.map((f) => f.paymentId))], doc.id, doc.type ?? "sale") : new Decimal(0);
  return { refunded: 0, applied: applied.toFixed(2), kept: total.minus(applied).toFixed(2) };
}

/** Set whatever is unallocated on these payments against the contact's open billed documents (sales: final; purchases: received), oldest first. */
async function applyUnallocated(tx: Tx, contactId: number, paymentIds: number[], excludeDocId: number, type: "sale" | "purchase" = "sale") {
  if (!paymentIds.length) return new Decimal(0);
  const docs = await tx.select({ id: s.documents.id, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal }).from(s.documents)
    .where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), type === "sale" ? eq(s.documents.status, "final") : inArray(s.documents.status, ["received", "partially_received"]), sql`${s.documents.id} <> ${excludeDocId}`, sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`))
    .orderBy(s.documents.docDate, s.documents.id).for("update");
  const open = new Map(docs.map((d) => [d.id, new Decimal(d.grandTotal).minus(d.paidTotal)]));
  let applied = new Decimal(0); const touched = new Set<number>();
  for (const pid of paymentIds) {
    const [p] = await tx.execute<{ free: string }>(sql`select p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0) as free
      from payments p where p.id = ${pid} and p.deleted_at is null for update`);
    let free = new Decimal(p?.free ?? 0);
    for (const d of docs) {
      if (free.lte(0.005)) break;
      const due = open.get(d.id)!; if (due.lte(0.005)) continue;
      const amt = Decimal.min(due, free);
      await tx.insert(s.paymentAllocations).values({ paymentId: pid, documentId: d.id, amount: amt.toFixed(4) })
        .onConflictDoUpdate({ target: [s.paymentAllocations.paymentId, s.paymentAllocations.documentId], set: { amount: sql`${s.paymentAllocations.amount} + excluded.amount` } });
      await tagWalletUse(tx, d.id, [{ paymentId: pid, amount: amt.toFixed(2) }]); // freed money = wallet, now used on this bill
      open.set(d.id, due.minus(amt)); free = free.minus(amt); applied = applied.plus(amt); touched.add(d.id);
    }
  }
  for (const id of touched) await refreshPaid(tx, id);
  return applied;
}

/** What a bill would come to, saved with this input; nothing is written. */
export async function saleTotalTx(tx: Tx, session: Session, input: SaleInput, keepDate: Date | null = null) {
  return (await buildSale(tx, session, input, keepDate)).totals.grandTotal;
}

/**
 * Edit a billed sale (docs/05 "Edits to finalised sales", docs/06 §Sales): within `transaction_edit_days`, no active
 * returns, not a kitchen bill. One transaction: the old stock goes back to its batches, the old lines move to a
 * `sale_revision` document (the ledger rows that point at them are never edited), the new lines are written and their
 * stock issued, and the invoice keeps its id, number, customer, location and payments. If the new total is below what
 * was paid, the newest allocations are trimmed and the difference stays as the customer's advance.
 */
export async function editFinalSaleTx(tx: Tx, session: Session, input: SaleInput,
  /** `covered`: money the caller sets against the bill right after, in this transaction (a rental's deposit or the customer's advance), so it is neither collected nor left due */
  o: { covered?: Decimal.Value } = {}) {
  const bid = session.business!.id;
  if (!can(session, "sale.update")) throw new AppError("You need permission: sale.update (edit a billed invoice)");
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id!), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"))).for("update");
  if (!d || d.status !== "final") throw new AppError("Only billed invoices can be edited here");
  await assertNotWithZatca(tx, d.id);
  if (!can(session, "sale.view_all") && d.createdBy !== session.user.id) throw new AppError("Invoice not found");
  const days = editDaysOf(session);
  if (!inEditWindow(d.finalisedAt ?? d.docDate, days)) throw new AppError(editWindowMessage(days, "invoice"), undefined, "CONFLICT");
  const ret = await tx.select({ n: sql<number>`count(*)` }).from(s.documents).where(and(eq(s.documents.parentId, d.id), eq(s.documents.type, "sale_return"), sql`${s.documents.status} <> 'cancelled'`));
  if (Number(ret[0]?.n) > 0) throw new AppError("This invoice has returns — edit is not possible. Cancel the return first, or return more items.", undefined, "CONFLICT");
  if (await hasTakenBackParts(tx, bid, d.id)) throw new AppError("A part of this bill was taken back into stock — edit is not possible", undefined, "CONFLICT");
  if (d.isKitchenOrder || d.tokenNo || d.parentId) throw new AppError("Kitchen bills can't be edited — cancel and bill again", undefined, "CONFLICT");
  if (input.locationId !== d.locationId) throw new AppError("The location of a billed invoice can't change", "locationId");
  await assertOpenPeriod(tx, bid, d.docDate);

  // The round, register and source stay the invoice's own; the browser can't restamp them.
  const { lines, totals, header, contact, at, margins } = await buildSale(tx, session, { ...input, subType: (d.subType ?? "invoice") as SaleInput["subType"], laneId: d.laneId, tripId: d.tripId, orderType: null, fromOrder: null }, new Date(d.docDate));
  await assertOpenPeriod(tx, bid, at, { id: input.locationId }); // the new date too: an invoice can't be moved into a closed period
  // A named customer's bill keeps its customer (the payments are theirs). A walk-in bill may be moved onto a customer's
  // account — its payments go with it — which is how a walk-in bill can take a higher total without collecting now.
  const [was] = d.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  const wasWalkIn = !d.contactId || !!was?.isDefault;
  const moved = header.contactId !== d.contactId;
  if (moved && !wasWalkIn) throw new AppError("The customer of a billed invoice can't change — its payments belong to them", "contactId");
  assertDiscountLimit(session, lines, totals);
  const paid = new Decimal(d.paidTotal), total = new Decimal(totals.grandTotal), covered = new Decimal(o.covered ?? 0);
  // money taken while editing (the difference when the total went up)
  const methodRows = await paymentMethodsFor(tx, bid, input.payments, { locationId: header.locationId, looseAccount: true });
  const collect = input.payments.filter((p) => methodRows.find((m) => m.id === p.paymentMethodId)?.kind !== "credit").reduce((a, p) => a.plus(p.amount), new Decimal(0));
  if (collect.gt(0) && !can(session, "sale.add_payment")) throw new AppError("You need permission: sale.add_payment", "payments");
  const toCollect = Decimal.max(total.minus(paid).minus(covered), 0);
  if (collect.gt(toCollect.plus(0.005))) throw new AppError(`Only ${toCollect.toFixed(2)} is left to collect on this invoice`, "payments");
  // what a walk-in bill already owes (an order given unpaid) may stay owed, but not grow
  const owed = Decimal.max(new Decimal(d.grandTotal).minus(paid), 0);
  if (contact.isDefault && total.gt(paid.plus(collect).plus(owed).plus(0.005))) throw new AppError(`A walk-in bill must be paid in full — collect ${total.minus(paid).minus(collect).toFixed(2)} now, or pick the customer's account`, "payments");
  const extraDue = total.minus(paid).minus(collect).minus(covered);
  if (extraDue.gt(0.005)) {
    if (!can(session, "sale.credit_sale")) throw new AppError("You need permission: sale.credit_sale — the new total is more than what was paid");
    if (contact.creditLimit != null && !can(session, "sale.credit_limit_override")) {
      const outstanding = (await customerOutstanding(tx, contact.id)).minus(Decimal.max(new Decimal(d.grandTotal).minus(d.paidTotal), 0));
      if (outstanding.plus(extraDue).gt(contact.creditLimit)) throw new AppError(`Credit limit exceeded: outstanding ${outstanding.toFixed(2)} + this ${extraDue.toFixed(2)} > limit ${Number(contact.creditLimit).toFixed(2)}`, undefined, "CREDIT_LIMIT");
    }
  }

  // 1. stock back to the batches it came from (opposite movements; nothing deleted)
  await holdBatchNumbers(tx, session, d.locationId!);
  await reverseDocumentStock(tx, d.id, { businessId: bid, createdBy: session.user.id });
  await unmakeForSale(tx, session, d.id, "Bill edited"); // what the new lines need is made again below
  // 2. the old lines move to a revision record, so the movements / allocations that reference them stay as they were
  const [rev] = await tx.insert(s.documents).values({
    publicId: ulid(), businessId: bid, locationId: d.locationId, contactId: d.contactId, type: "sale_revision", status: "superseded", parentId: d.id,
    docDate: d.docDate, subtotal: d.subtotal, taxAmount: d.taxAmount, discountAmount: d.discountAmount, grandTotal: d.grandTotal, createdBy: session.user.id,
    meta: { revisionOf: d.id, docNo: d.docNo, editedAt: new Date().toISOString() },
  }).returning({ id: s.documents.id });
  await tx.update(s.documentLines).set({ documentId: rev!.id }).where(eq(s.documentLines.documentId, d.id));
  // 3. new header + lines, same number; 4. their stock
  // What a billed invoice keeps no matter what the form sends.
  const KEEP = new Set(["contactId", "locationId", "subType", "source", "laneId", "tripId"]);
  if (d.subType === "repair" || d.subType === "rental") KEEP.add("commissionAgentId"); // the job's / rental's agent; its bill is edited without picking one again
  const editable = Object.fromEntries(Object.entries(header).filter(([k]) => !KEEP.has(k))) as Partial<typeof header>;
  await tx.update(s.documents).set({ ...editable, ...totals, updatedAt: new Date(), meta: sql`${s.documents.meta} || ${JSON.stringify({ editCount: Number((d.meta as { editCount?: number } | null)?.editCount ?? 0) + 1, lastEditedAt: new Date().toISOString() })}::jsonb` }).where(eq(s.documents.id, d.id));
  const lineIds = await insertLines(tx, bid, d.id, lines);
  await saveMarginLines(tx, bid, d.id, lineIds, margins);
  await postStock(tx, session, d.id, lineIds, lines, input, at);
  // 5. money: paid above the new total → trim the newest allocations; the rest of those payments is the customer's advance
  let advance = new Decimal(0), pointsBack = new Decimal(0);
  if (paid.gt(total.plus(0.005))) {
    let excess = paid.minus(total);
    const handBack = new Map<number, Decimal>();
    const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId, amount: s.paymentAllocations.amount }).from(s.paymentAllocations)
      .innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).where(eq(s.paymentAllocations.documentId, d.id))
      .orderBy(sql`${s.payments.paidAt} desc`, sql`${s.payments.id} desc`);
    // points come off first and go back as points, so as little money as possible moves
    const points = await pointsPaymentIds(tx, allocs.map((a) => a.paymentId));
    allocs.sort((a, b) => Number(points.has(b.paymentId)) - Number(points.has(a.paymentId)));
    for (const a of allocs) {
      if (excess.lte(0.005)) break;
      const cut = Decimal.min(new Decimal(a.amount), excess);
      const key = and(eq(s.paymentAllocations.paymentId, a.paymentId), eq(s.paymentAllocations.documentId, d.id));
      if (cut.gte(new Decimal(a.amount).minus(0.00005))) await tx.delete(s.paymentAllocations).where(key);
      else await tx.update(s.paymentAllocations).set({ amount: new Decimal(a.amount).minus(cut).toFixed(4) }).where(key);
      // A walk-in has no account to hold an advance: the difference is handed back (below)
      const isPoints = points.has(a.paymentId);
      if (contact.isDefault || isPoints) handBack.set(a.paymentId, (handBack.get(a.paymentId) ?? new Decimal(0)).plus(cut));
      excess = excess.minus(cut);
      if (isPoints) pointsBack = pointsBack.plus(cut); else advance = advance.plus(cut);
    }
    // ... by a refund payment today on this cashier's register; the original payment is left as it was taken. Both are
    // parked on the revision record (out of the books, like the old lines), so neither reads as a free advance.
    await reversePaymentsTx(tx, session, rev!.id, handBack, `Refund — ${d.docNo ?? `#${d.id}`} edited`);
  }
  if (moved) {
    await tx.update(s.documents).set({ contactId: header.contactId }).where(eq(s.documents.id, d.id));
    await tx.execute(sql`update payments set contact_id = ${header.contactId}, updated_at = now() where business_id = ${bid} and id in (select payment_id from payment_allocations where document_id = ${d.id})`);
  }
  await refreshPaid(tx, d.id);
  let change = "0.00";
  if (collect.gt(0)) {
    const [now] = await tx.select({ paidTotal: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d.id));
    const reg = await openRegisterFor(tx, session.user.id);
    const r = await postPayments(tx, session, d.id, { locationId: d.locationId!, contactId: header.contactId!, laneId: d.laneId, tripId: d.tripId }, input.payments, methodRows, totals.grandTotal, new Date(), reg?.id ?? null, now?.paidTotal ?? 0);
    change = r.change;
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: d.id, action: "edited", changes: { docNo: d.docNo, revisionId: rev!.id, before: { grandTotal: d.grandTotal, contactId: d.contactId }, after: { grandTotal: totals.grandTotal, contactId: header.contactId }, collected: collect.toFixed(2), [contact.isDefault ? "refunded" : "keptAsAdvance"]: advance.toFixed(2), ...(pointsBack.gt(0) ? { pointsBack: pointsBack.toFixed(2) } : {}) } });
  await syncDocumentCommissions(tx, session, d.id);
  const [after] = await tx.select({ paidTotal: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d.id));
  return { id: d.id, docNo: d.docNo, grandTotal: totals.grandTotal, change, due: Decimal.max(total.minus(after?.paidTotal ?? 0), 0).toFixed(2), status: "final" as const, tokenNo: d.tokenNo, registerId: null as number | null, contactId: header.contactId, keptAsAdvance: contact.isDefault ? "0.00" : advance.toFixed(2), refunded: contact.isDefault ? advance.toFixed(2) : "0.00", /** value given back as loyalty points */ pointsBack: pointsBack.toFixed(2), wallet: "0.00" };
}
