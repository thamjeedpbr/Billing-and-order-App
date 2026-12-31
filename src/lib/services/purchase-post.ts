import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { computeLine, computeTotals, insertDocument, insertLines, refreshPaid, taxContextFor, type LineInput } from "./documents";
import { editDaysOf, editWindowMessage, inEditWindow } from "@/lib/sale-rules";
import { receiveStock, type Tx } from "./stock";
import { normaliseSerial, serialsField } from "@/lib/serials";
import { openRegisterFor } from "./register";
import { payLinesOf, type SplitPay } from "@/lib/payments/split";
import { getOrCreateCustomProduct, paymentMethodsFor, releaseDocumentPayments } from "./sale-post";
import { reverseDocumentStock } from "./stock";
import { liveDealOf } from "./investment-deals";
import { syncVariantPrices } from "./variants";
import { fyRange, normBillNo, supplierBillRule } from "@/lib/supplier-bill";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine } from "@/lib/auth/locations";

/**
 * Purchase posting (modules/purchases.md), kept out of the "use server" file so other screens — the back-office
 * Purchases window (purchases.ts) and the counter's quick purchase (counter-purchase.ts) — post through the same code
 * inside their own transaction.
 */

/** Branch-restricted staff act only on their own locations' purchases. */
export const inMyLocations = (session: Session, locationId: number | null) => locationId == null || can(session, "location.access_all") || session.locationIds.includes(locationId);


const num = (msg = "Invalid number") => z.preprocess((v) => (v === "" || v == null ? "0" : v), z.coerce.number({ message: msg }));
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
export const lineSchema = z.object({
  variationId: z.coerce.number().int(),                // 0 = custom item (no stock): `description` carries its name
  description: z.string().trim().nullable().default(null),
  quantity: z.coerce.number().positive("Qty must be > 0"),
  unitPrice: num().pipe(z.number().min(0)),
  priceMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null),
  discountValue: num().pipe(z.number().min(0)).default(0),
  taxCategoryId: optInt,
  sellPriceInc: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
  note: z.string().trim().nullable().default(null),
});
export const headerSchema = z.object({
  contactId: z.coerce.number({ message: "Pick a supplier" }).int(),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  docDate: z.string().min(1, "Required"),
  expectedAt: z.string().nullable().default(null),
  referenceNo: z.string().trim().nullable().default(null),
  notes: z.string().trim().nullable().default(null),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null),
  discountValue: num().pipe(z.number().min(0)).default(0),
  shippingCharges: num().pipe(z.number().min(0)).default(0),
  otherCharges: z.array(z.object({ label: z.string().trim(), amount: num().pipe(z.number().min(0)) })).default([]),
  lines: z.array(lineSchema).min(1, "Add at least one line"),
  receiveNow: z.boolean().default(false),
});


export async function assertSupplier(tx: Parameters<typeof computeLine>[0], session: Session, contactId: number) {
  const c = await tx.select({ id: s.contacts.id, kind: s.contacts.kind }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt)));
  if (!c[0] || c[0].kind === "customer") throw new AppError("Pick a supplier", "contactId");
}

/**
 * Supplier's bill no. rule (Settings › Business › Purchases): optionally mandatory, and unique per supplier per
 * financial year. The supplier row is locked so two concurrent saves of the same bill can't both pass.
 */
export async function assertSupplierBill(tx: Tx, session: Session, p: { contactId: number; referenceNo: string | null; docDate: string; excludeId: number | null }) {
  const rule = supplierBillRule(session.business!.settings);
  const ref = normBillNo(p.referenceNo);
  if (!ref) { if (rule.required) throw new AppError("Enter the supplier's bill no.", "referenceNo"); return; }
  if (!rule.unique) return;
  await tx.select({ id: s.contacts.id }).from(s.contacts).where(eq(s.contacts.id, p.contactId)).for("update");
  const fy = fyRange(p.docDate, session.business!.fyStartMonth ?? 4);
  const dup = await tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents)
    .where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase"), eq(s.documents.contactId, p.contactId),
      sql`${s.documents.status} <> 'cancelled'`, sql`lower(trim(${s.documents.referenceNo})) = ${ref}`,
      sql`${s.documents.docDate} >= ${fy.from}::date`, sql`${s.documents.docDate} < ${fy.to}::date`,
      p.excludeId ? sql`${s.documents.id} <> ${p.excludeId}` : undefined)).limit(1);
  if (dup[0]) throw new AppError(`Bill no. ${p.referenceNo!.trim()} is already entered for this supplier in FY ${fy.label} (${dup[0].docNo ?? `#${dup[0].id}`}, ${new Date(dup[0].docDate).toISOString().slice(0, 10)})`, "referenceNo");
}


export async function buildPurchase(tx: Parameters<typeof computeLine>[0], session: Session, input: z.infer<typeof headerSchema>, excludeId: number | null = null) {
  await assertSupplier(tx, session, input.contactId);
  await assertSupplierBill(tx, session, { contactId: input.contactId, referenceNo: input.referenceNo, docDate: input.docDate, excludeId });
  if (!session.locationIds.includes(input.locationId) && !session.permissions.has("location.access_all")) throw new AppError("No access to this location", "locationId");
  const ctx = await taxContextFor(tx, session.business!.id, input.locationId, input.contactId, input.docDate);
  const lines = []; let n = 1;
  for (const l of input.lines) {
    if (l.variationId) { lines.push(await computeLine(tx, ctx, { ...l, description: l.description || null } as LineInput, n++)); continue; }
    const custom = await getOrCreateCustomProduct(tx, session.business!.id);
    lines.push(await computeLine(tx, ctx, { ...l, variationId: custom.variationId, description: l.description || "Custom Item" } as LineInput, n++));
  }
  const totals = computeTotals(lines, { discountType: input.discountType, discountValue: input.discountValue, shippingCharges: input.shippingCharges, otherCharges: input.otherCharges });
  const dd = atLocalDate(input.docDate, session.business!.timeZone);
  const header = { locationId: input.locationId, contactId: input.contactId, docDate: dd, expectedAt: input.expectedAt || null, referenceNo: input.referenceNo, notes: input.notes };
  return { lines, totals, header };
}


export const receiveSchema = z.object({
  id: z.coerce.number().int(),
  receivedAt: z.string().min(1),
  lines: z.array(z.object({
    lineId: z.coerce.number().int(),
    quantity: z.coerce.number().min(0),                 // received now (0 = not received)
    unitCost: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
    lotNumber: z.string().trim().nullable().default(null), mfgDate: z.string().nullable().default(null), expiryDate: z.string().nullable().default(null),
    updateSellPrice: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
    serials: serialsField,
  })),
});


export type PayLine = { amount: number; paymentMethodId: number; accountId: number | null; referenceNo: string | null };

/** Receive lines of an ordered purchase into stock (FIFO layers, batches, landed cost); the purchase must be this business's. */
export async function receivePurchaseTx(tx: Tx, session: Session, input: z.infer<typeof receiveSchema>) {
  const bid = session.business!.id;
  const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status !== "ordered" && doc.status !== "partially_received") throw new AppError(`Cannot receive a purchase in status '${doc.status}'`);
  const lines = await tx.select({ l: s.documentLines, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, expiryPeriod: s.products.expiryPeriod, expiryPeriodUnit: s.products.expiryPeriodUnit, taxMode: s.products.taxMode, manageStock: s.products.manageStock, name: s.products.name, sku: s.products.sku })
    .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).where(eq(s.documentLines.documentId, input.id));
  /** products received now that don't track stock: billed, nothing added to stock — the screens say so (custom items are meant to be that way) */
  const untracked = new Set<string>();
  const at = atLocalDate(String(input.receivedAt), session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at);
  // The books post a purchase on its doc_date from its first receipt on (gl.ts: received / partially_received), so the
  // first receipt moves doc_date from the order date to the receipt date: the purchase, its input tax and the stock all
  // land in the period the goods came in, which is the period just checked above. The order date is kept in meta.
  // Later receipts change nothing in the books (the whole bill already posted), so the date stays.
  const firstReceipt = doc.status === "ordered";
  let allDone = true, anyReceived = false;
  const orderedSubtotal = lines.reduce((a, r) => a.plus(new Decimal(r.l.unitPriceInc).mul(r.l.quantityOrdered ?? r.l.quantity)), new Decimal(0));
  // share of each line's price the bill discount leaves (percentage, or a fixed amount over the ordered value)
  const billDisc = doc.discountType === "percentage" ? new Decimal(doc.discountValue).div(100) : orderedSubtotal.gt(0) ? new Decimal(doc.discountValue).div(orderedSubtotal) : new Decimal(0);
  const keep = Decimal.max(new Decimal(1).minus(billDisc), 0);
  // shipping / other charges are spread by value over the order — or over what came in, when more came than was ordered,
  // so the batches never carry more of the charges than the bill has
  const receivedSubtotal = lines.reduce((a, r) => a.plus(new Decimal(r.l.unitPriceInc).mul(new Decimal(r.l.quantityReceived ?? 0).plus(input.lines.find((x) => x.lineId === r.l.id)?.quantity ?? 0))), new Decimal(0));
  const chargeBase = Decimal.max(orderedSubtotal, receivedSubtotal);
  for (const row of lines) {
    const l = row.l; const inp = input.lines.find((x) => x.lineId === l.id);
    const already = new Decimal(l.quantityReceived ?? 0); const ordered = new Decimal(l.quantityOrdered ?? l.quantity);
    const now = new Decimal(inp?.quantity ?? 0);
    if (now.lte(0)) { if (already.lt(ordered)) allDone = false; continue; }
    if (row.trackBatches && !inp?.lotNumber) throw new AppError(`Batch number required for line ${l.lineNo}`, `lines.${l.lineNo}.lotNumber`);
    let expiry = inp?.expiryDate || null;
    if (row.trackExpiry && !expiry && inp?.mfgDate && row.expiryPeriod) { const d = new Date(inp.mfgDate); if (row.expiryPeriodUnit === "months") d.setMonth(d.getMonth() + Number(row.expiryPeriod)); else d.setDate(d.getDate() + Number(row.expiryPeriod)); expiry = d.toISOString().slice(0, 10); }
    if (row.trackExpiry && !expiry) throw new AppError(`Expiry date required for line ${l.lineNo}`, `lines.${l.lineNo}.expiryDate`);
    // received at another price than ordered (review M5): the line takes that price, so the supplier is owed what the
    // stock is worth — every price field (and the line's tax) scales by the same ratio; the totals follow in rebillPurchase
    if (inp?.unitCost != null && new Decimal(inp.unitCost).minus(l.unitPriceExc).abs().gt(0.0001)) await repriceLine(tx, l, new Decimal(inp.unitCost));
    // a bill discount lowers what the goods cost (review H10): the batch carries the price net of its share
    const unitCost = (inp?.unitCost != null ? new Decimal(inp.unitCost) : new Decimal(l.unitPriceExc)).mul(keep);
    // landed cost share of shipping/other charges by value
    // (by the ordered value: once a receipt bills only what came in, lineTotal / subtotal follow the received quantities)
    const extra = new Decimal(doc.shippingCharges).plus(doc.otherCharges.reduce((a, c) => a.plus(c.amount), new Decimal(0)));
    const share = extra.gt(0) && chargeBase.gt(0) ? extra.mul(l.unitPriceInc).div(chargeBase) : new Decimal(0);
    const total = already.plus(now);
    if (total.gt(ordered.mul(1.5))) throw new AppError(`Line ${l.lineNo}: received more than 150% of ordered`);
    // a non-stock line (custom / service item) is billed but never enters stock, and its placeholder product's prices stay put
    if (!row.manageStock) { if (!row.sku?.startsWith("CUSTOM-")) untracked.add(row.name); await tx.update(s.documentLines).set({ quantityReceived: total.toString() }).where(eq(s.documentLines.id, l.id)); anyReceived = true; if (total.lt(ordered)) allDone = false; continue; }
    await receiveStock(tx, { businessId: bid, locationId: doc.locationId!, variationId: l.variationId, productId: l.productId, type: "purchase", qty: now.toString(), unitCost: unitCost.plus(share).toString(), documentId: doc.id, documentLineId: l.id, movedAt: at, createdBy: session.user.id, batch: { lotNumber: inp?.lotNumber, mfgDate: inp?.mfgDate || null, expiryDate: expiry }, serials: inp?.serials?.map((n) => ({ number: n })) });
    await tx.update(s.documentLines).set({ quantityReceived: total.toString(), lotNumber: inp?.lotNumber ?? l.lotNumber, mfgDate: inp?.mfgDate || l.mfgDate, expiryDate: expiry ?? l.expiryDate,
      ...(inp?.serials?.length ? { serialNumbers: [...(l.serialNumbers ?? []), ...inp.serials.map(normaliseSerial)] } : {}) }).where(eq(s.documentLines.id, l.id));
    // keep product purchase price / optional selling price current
    const patch: Partial<typeof s.variations.$inferInsert> = { purchasePriceExc: unitCost.toString(), updatedAt: new Date() };
    const sell = inp?.updateSellPrice ?? (l.sellPriceInc ? Number(l.sellPriceInc) : null);
    if (sell != null && sell > 0) patch.sellPriceInc = String(sell);
    await tx.update(s.variations).set(patch).where(and(eq(s.variations.id, l.variationId), eq(s.variations.businessId, bid)));
    await syncVariantPrices(tx, [l.productId]); // its variants that follow this price
    anyReceived = true;
    if (total.lt(ordered)) allDone = false;
  }
  if (!anyReceived) throw new AppError("Nothing received — enter a quantity on at least one line");
  const status = allDone ? "received" : "partially_received";
  const receipts = ((doc.meta.receipts as unknown[]) ?? []).concat([{ at: at.toISOString(), by: session.user.id, lines: input.lines.filter((x) => x.quantity > 0) }]);
  await tx.update(s.documents).set({ status, finalisedAt: allDone ? at : null, updatedAt: new Date(),
    ...(firstReceipt ? { docDate: at, meta: { ...doc.meta, receipts, orderedOn: doc.docDate.toISOString() } } : { meta: { ...doc.meta, receipts } }) }).where(eq(s.documents.id, doc.id));
  await rebillPurchase(tx, doc.id, "received");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase", entityId: doc.id, action: allDone ? "received" : "partially_received" });
  return { id: doc.id, status, untracked: [...untracked] };
}

/** Set a purchase line's ex-tax unit price to `exc` (review M5): unit prices, tax per unit, a fixed line discount and the
 *  tax breakup scale by exc ÷ the old price; a line that had no price takes `exc` with tax at its rate. Totals: rebillPurchase. */
async function repriceLine(tx: Tx, l: typeof s.documentLines.$inferSelect, exc: Decimal) {
  const old = new Decimal(l.unitPriceExc);
  const f4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
  let patch: Partial<typeof s.documentLines.$inferInsert>;
  if (old.gt(0)) {
    const r = exc.div(old);
    patch = { unitPriceBeforeDiscount: f4(new Decimal(l.unitPriceBeforeDiscount).mul(r)), unitPriceExc: f4(exc), unitTax: f4(new Decimal(l.unitTax).mul(r)), unitPriceInc: f4(new Decimal(l.unitPriceInc).mul(r)),
      lineDiscountValue: l.lineDiscountType === "fixed" ? f4(new Decimal(l.lineDiscountValue).mul(r)) : l.lineDiscountValue,
      taxBreakup: l.taxBreakup.map((c) => ({ ...c, amount: f4(new Decimal(c.amount).mul(r)) })) };
  } else {
    const tax = exc.mul(l.taxRate).div(100); const rateSum = l.taxBreakup.reduce((a, c) => a + Number(c.rate), 0); const q = new Decimal(l.quantity);
    patch = { unitPriceBeforeDiscount: f4(exc), unitPriceExc: f4(exc), unitTax: f4(tax), unitPriceInc: f4(exc.plus(tax)),
      taxBreakup: l.taxBreakup.map((c) => ({ ...c, amount: f4(rateSum > 0 ? tax.mul(c.rate).div(rateSum).mul(q) : new Decimal(0)) })) };
  }
  await tx.update(s.documentLines).set(patch).where(eq(s.documentLines.id, l.id));
  Object.assign(l, patch);
}

/**
 * A purchase bills what came in (review H1): every line's quantity becomes its received quantity (`quantity_ordered`
 * keeps the order), and the totals follow — a part-received purchase owes the supplier only for what arrived, and
 * receiving more than ordered owes for the extra, so the supplier's balance and the ledger match the stock.
 * `to: "ordered"` (receipt reverted) puts the ordered quantities back. Shipping / other charges stay whole; a fixed
 * bill discount is shared in proportion to the value billed. Prices and tax per unit never change.
 */
export async function rebillPurchase(tx: Tx, id: number, to: "received" | "ordered") {
  const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, id));
  if (!doc) return;
  const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, id));
  const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
  // lines as they stand: was the bill discount taken off the tax? (documents billed before 2026-10-14: no)
  const lineTaxNow = lines.reduce((a, l) => a.plus(D(l.quantity).mul(l.unitTax)), new Decimal(0));
  const reducesTax = !(D(doc.discountAmount).gt(0) && D(doc.taxAmount).gte(lineTaxNow.minus(0.0001)));
  let changed = false;
  const billed = lines.map((l) => {
    const ordered = D(l.quantityOrdered ?? l.quantity);
    const qty = to === "ordered" ? ordered : D(l.quantityReceived);
    if (!qty.eq(l.quantity) || !D(l.unitPriceInc).mul(qty).minus(l.lineTotal).abs().lt(0.0001)) changed = true; // quantity, or a price set on receipt (M5)
    const rateSum = l.taxBreakup.reduce((a, c) => a + Number(c.rate), 0);
    const oldQty = D(l.quantity);
    // per-unit share of each tax component: by its stored amount (the line's own split), else by rate
    const taxBreakup = l.taxBreakup.map((c) => ({ ...c, amount: (oldQty.gt(0) ? D(c.amount).div(oldQty) : rateSum > 0 ? D(l.unitTax).mul(c.rate).div(rateSum) : new Decimal(0)).mul(qty).toDecimalPlaces(4).toString() }));
    return { id: l.id, qty, ordered, lineTotal: D(l.unitPriceInc).mul(qty), lineTax: D(l.unitTax).mul(qty), orderedTotal: D(l.unitPriceInc).mul(ordered), taxBreakup };
  });
  if (!changed) return;
  const subtotal = billed.reduce((a, l) => a.plus(l.lineTotal), new Decimal(0));
  const orderedSubtotal = billed.reduce((a, l) => a.plus(l.orderedTotal), new Decimal(0));
  const fixed = doc.discountType !== "percentage";
  const discount = fixed ? (orderedSubtotal.gt(0) ? D(doc.discountValue).mul(subtotal).div(orderedSubtotal) : new Decimal(0)) : D(doc.discountValue);
  const totals = computeTotals(billed.map((l) => ({ lineTotal: l.lineTotal.toString(), lineTax: l.lineTax.toString(), taxBreakup: l.taxBreakup })) as never,
    { discountType: doc.discountType as "fixed" | "percentage" | null, discountValue: discount.toString(), shippingCharges: doc.shippingCharges, otherCharges: doc.otherCharges, discountReducesTax: reducesTax });
  for (const l of billed) await tx.update(s.documentLines).set({ quantity: l.qty.toString(), quantityOrdered: l.ordered.toString(), lineTotal: l.lineTotal.toDecimalPlaces(4).toString(), taxBreakup: l.taxBreakup }).where(eq(s.documentLines.id, l.id));
  await tx.update(s.documents).set({ ...totals, discountValue: fixed ? doc.discountValue : totals.discountValue, updatedAt: new Date() }).where(eq(s.documents.id, id));
  await settleOverpayment(tx, id);
  await refreshPaid(tx, id);
}

/**
 * Paid ahead, then billed less (fewer goods came in than were ordered): the money set against the purchase above its
 * new total goes back to the supplier's wallet (our advance with them) — newest payment first — and is remembered in
 * `meta.heldBack`. A later receipt (or a revert to ordered) that raises the bill again takes it back first, as far as
 * the payment is still free. An investors' payment (investment_deals) is never trimmed: it goes with its deal.
 */
async function settleOverpayment(tx: Tx, id: number) {
  const [doc] = await tx.execute<{ total: string; held: Array<{ paymentId: number; amount: string }> | null }>(sql`
    select grand_total as total, meta->'heldBack' as held from documents where id = ${id}`);
  if (!doc) return;
  const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
  // 1. what was held back before comes back onto the bill (capped by what each payment still has free)
  for (const h of doc.held ?? []) {
    const [p] = await tx.execute<{ free: string }>(sql`select p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0) as free
      from payments p where p.id = ${h.paymentId} and p.deleted_at is null for update`);
    const add = Decimal.min(D(h.amount), D(p?.free));
    if (add.gt(0.00005)) await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${h.paymentId}, ${id}, ${add.toFixed(4)})
      on conflict (payment_id, document_id) do update set amount = payment_allocations.amount + excluded.amount`);
  }
  // 2. anything now above the bill (money and credit notes set against it, as refreshPaid counts them) goes back
  const [st] = await tx.execute<{ paid: string }>(sql`select
    coalesce((select sum(amount) from payment_allocations where document_id = ${id}), 0)
    + coalesce((select sum((r.meta->>'creditApplied')::numeric) from documents r where r.parent_id = ${id} and r.type = 'purchase_return' and r.status = 'final'), 0) as paid`);
  let excess = D(st?.paid).minus(doc.total);
  const held: Array<{ paymentId: number; amount: string }> = [];
  if (excess.gt(0.004)) {
    const allocs = await tx.execute<{ payment_id: number; amount: string }>(sql`
      select pa.payment_id, pa.amount from payment_allocations pa join payments p on p.id = pa.payment_id
       where pa.document_id = ${id} and not exists (select 1 from investment_deals d where d.payment_id = p.id and d.status <> 'cancelled')
       order by p.paid_at desc, p.id desc for update of pa`);
    for (const a of allocs) {
      if (excess.lte(0.004)) break;
      const take = Decimal.min(excess, D(a.amount));
      if (take.gte(D(a.amount).minus(0.00005))) await tx.execute(sql`delete from payment_allocations where payment_id = ${a.payment_id} and document_id = ${id}`);
      else await tx.execute(sql`update payment_allocations set amount = amount - ${take.toFixed(4)} where payment_id = ${a.payment_id} and document_id = ${id}`);
      held.push({ paymentId: Number(a.payment_id), amount: take.toFixed(4) });
      excess = excess.minus(take);
    }
  }
  if (held.length || doc.held?.length) await tx.execute(sql`update documents set meta = case when ${held.length > 0} then meta || jsonb_build_object('heldBack', ${JSON.stringify(held)}::jsonb) else meta - 'heldBack' end where id = ${id}`);
}

/** One payment against the (row-locked) purchase; `doc` is re-read by the caller between lines so `due` stays true. */
export async function payPurchaseTx(tx: Tx, session: Session, id: number, line: PayLine & { paidAt: string; note: string | null; registerId?: number | null },
  /** `counterBuy`: buying a used device from a walk-in seller (used-devices.ts, its own permissions) — not paying a supplier. */
  opts: { counterBuy?: boolean; /** paid from where the investors' money is held (investment-deals.ts) */ anyBranch?: boolean } = {}) {
  const bid = session.business!.id;
  // Money out to a supplier needs both the purchase right and payment.pay_supplier (review H4): a store keeper who
  // can raise a purchase (and add the supplier) must not also be able to pay it.
  if (!opts.counterBuy && !(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))) throw new AppError("You are not allowed to pay suppliers");
  const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status === "cancelled") throw new AppError("Cancelled purchase");
  const due = new Decimal(doc.grandTotal).minus(doc.paidTotal);
  if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  const [method] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }], { locationId: doc.locationId, anyBranch: opts.anyBranch });
  if (method?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  await assertOpenPeriod(tx, bid, atLocalDate(line.paidAt, session.business!.timeZone), { id: doc.locationId });
  await assertAccountsMine(tx, session, [line.accountId]);
  // paid from the counter: the cashier's open register (a caller may name one, or pass null to keep it off any register)
  const registerId = line.registerId !== undefined ? line.registerId : (await openRegisterFor(tx, session.user.id))?.id ?? null;
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: doc.contactId, direction: "out", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? method?.defaultAccountId ?? null, amount: String(line.amount), paidAt: atLocalDate(line.paidAt, session.business!.timeZone), referenceNo: line.referenceNo, note: line.note, cashRegisterId: registerId, createdBy: session.user.id }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: doc.id, amount: String(line.amount) });
  await refreshPaid(tx, doc.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "created", changes: { purchase: doc.id, amount: line.amount } });
  return p!.id;
}

export type SavedPurchase = { id: number; docNo: string | null; /** stock came in on this save */ received?: boolean; /** batch / expiry still to be typed on the receive screen */ needsDetails?: boolean; /** investors paid on this save */ dealNo?: string; /** received, but these products don't track stock: nothing was added for them */ untracked?: string[] };

/**
 * Buy stock from the Purchases window (purchases.ts createPurchase): the purchase, and in the same transaction
 * - `receiveNow` ("Yes, it is here"): every line received in full, so stock goes up on this one save. Lines that need a
 *   batch number or an expiry date cannot be received without them: the purchase is then left as ordered and
 *   `needsDetails` sends the user to the receive screen to type them.
 * - `pay.amount` (Paid now / Part now): one payment to the supplier, or one per method with `pay.split` (Multi-pay,
 *   adding up to it), never more than the bill; the rest stays on their account.
 */
export async function createPurchaseTx(tx: Tx, session: Session, input: z.infer<typeof headerSchema>, pay: { amount: number; paymentMethodId: number | null; accountId: number | null; referenceNo: string | null; split?: SplitPay[] | null }): Promise<SavedPurchase> {
  const { lines, totals, header } = await buildPurchase(tx, session, input);
  const doc = await insertDocument(tx, session, { type: "purchase", status: "ordered", docType: "purchase", header, lines, totals });
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "purchase", entityId: doc.id, action: "created", changes: { docNo: doc.docNo, grandTotal: totals.grandTotal } });
  let received = false, needsDetails = false, untracked: string[] = [];
  if (input.receiveNow) {
    const saved = await tx.select({ id: s.documentLines.id, quantity: s.documentLines.quantity, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry })
      .from(s.documentLines).leftJoin(s.products, eq(s.products.id, s.documentLines.productId)).where(eq(s.documentLines.documentId, doc.id));
    needsDetails = saved.some((l) => l.trackBatches || l.trackExpiry);
    if (!needsDetails) {
      ({ untracked } = await receivePurchaseTx(tx, session, { id: doc.id, receivedAt: input.docDate, lines: saved.map((l) => ({ lineId: l.id, quantity: Number(l.quantity), unitCost: null, lotNumber: null, mfgDate: null, expiryDate: null, updateSellPrice: null })) }));
      received = true;
    }
  }
  const amount = Decimal.min(new Decimal(pay.amount || 0), new Decimal(totals.grandTotal)).toDecimalPlaces(2);
  if (amount.gt(0) && (pay.paymentMethodId || pay.split?.length)) {
    for (const l of payLinesOf(pay.split, amount, { paymentMethodId: pay.paymentMethodId!, accountId: pay.accountId, referenceNo: pay.referenceNo })) await payPurchaseTx(tx, session, doc.id, { ...l, paidAt: input.docDate, note: null });
  }
  return { id: doc.id, docNo: doc.docNo, received, needsDetails, ...(untracked.length ? { untracked } : {}) };
}

/**
 * Quick purchase (Simple POS › Buy stock, counter-purchase.ts): bill + receive everything at once + pay it in full out
 * of the cashier's open register, or leave it unpaid (`paymentMethodId` null → on the supplier's account).
 * Prices are per unit with tax; tax comes from each product, never from the caller.
 */
export type QuickPurchaseInput = {
  contactId: number; locationId: number; docDate: string; referenceNo: string | null;
  lines: Array<{ variationId: number; quantity: number; price: number }>;
  paymentMethodId: number | null; accountId: number | null;
  /** Multi-pay: several methods adding up to the bill, in place of `paymentMethodId` */
  split?: SplitPay[] | null;
};
/**
 * What a supplier sold us before (Buy stock lists these first): variation → last price paid per unit (tax included),
 * newest purchase first. Cancelled bills don't count.
 */
export async function supplierItemHistory(db: Pick<Tx, "execute">, businessId: number, supplierId: number, limit = 60) {
  const rows = await db.execute<{ variation_id: number; price: string }>(sql`
    select variation_id, price from (
      select distinct on (dl.variation_id) dl.variation_id, (dl.unit_price_inc / nullif(dl.unit_multiplier, 0))::numeric(18,2)::text as price, d.doc_date, d.id
      from ${s.documentLines} dl join ${s.documents} d on d.id = dl.document_id
      where d.business_id = ${businessId} and d.type = 'purchase' and d.status <> 'cancelled' and d.contact_id = ${supplierId}
      order by dl.variation_id, d.doc_date desc, d.id desc
    ) h order by doc_date desc, id desc limit ${limit}`);
  return rows.map((r) => ({ variationId: Number(r.variation_id), price: r.price }));
}

export async function quickPurchaseTx(tx: Tx, session: Session, input: QuickPurchaseInput) {
  const bid = session.business!.id;
  // tax comes from each product (never from the client); tracked / shared-stock items can't be received from here
  const vars = await tx.select({ id: s.variations.id, taxCategoryId: s.products.taxCategoryId, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, manageStock: s.products.manageStock, baseVariationId: s.variations.baseVariationId, ownStock: s.variations.ownStock, name: s.products.name })
    .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), inArray(s.variations.id, input.lines.map((l) => l.variationId))));
  const byId = new Map(vars.map((v) => [v.id, v]));
  for (const l of input.lines) {
    const v = byId.get(l.variationId);
    if (!v) throw new AppError("An item is no longer available — remove it and add it again");
    if (v.trackBatches || v.trackExpiry) throw new AppError(`${v.name} needs a batch / expiry — enter it from Purchases`);
    if (!v.manageStock || (v.baseVariationId != null && !v.ownStock)) throw new AppError(`${v.name} can't be bought from here`);
  }
  const header = headerSchema.parse({
    contactId: input.contactId, locationId: input.locationId, docDate: input.docDate, referenceNo: input.referenceNo, notes: null, receiveNow: true,
    lines: input.lines.map((l) => ({ variationId: l.variationId, quantity: l.quantity, unitPrice: l.price, priceMode: "inclusive", taxCategoryId: byId.get(l.variationId)!.taxCategoryId ?? null })),
  });
  const { lines, totals, header: h } = await buildPurchase(tx, session, header);
  const doc = await insertDocument(tx, session, { type: "purchase", status: "ordered", docType: "purchase", header: h, lines, totals });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase", entityId: doc.id, action: "created", changes: { docNo: doc.docNo, grandTotal: totals.grandTotal, from: "counter" } });
  // all of it is here: receive every line in full
  const saved = await tx.select({ id: s.documentLines.id, quantity: s.documentLines.quantity }).from(s.documentLines).where(eq(s.documentLines.documentId, doc.id));
  await receivePurchaseTx(tx, session, {
    id: doc.id, receivedAt: input.docDate,
    lines: saved.map((l) => ({ lineId: l.id, quantity: Number(l.quantity), unitCost: null, lotNumber: null, mfgDate: null, expiryDate: null, updateSellPrice: null })),
  });
  const total = new Decimal(totals.grandTotal).toDecimalPlaces(2);
  const paid = input.paymentMethodId != null || !!input.split?.length;
  if (paid && total.gt(0)) {
    const pays = payLinesOf(input.split, total, { paymentMethodId: input.paymentMethodId!, accountId: input.accountId, referenceNo: null });
    const pms = await tx.select({ ok: s.paymentMethods.allowedInPurchase }).from(s.paymentMethods).where(and(inArray(s.paymentMethods.id, pays.map((p) => p.paymentMethodId)), eq(s.paymentMethods.businessId, bid)));
    if (pms.some((m) => !m.ok)) throw new AppError("This payment method isn't used for supplier payments — pick another", "paymentMethodId");
    const reg = await openRegisterFor(tx, session.user.id);
    for (const l of pays) await payPurchaseTx(tx, session, doc.id, { ...l, referenceNo: l.referenceNo ?? input.referenceNo, paidAt: input.docDate, note: null, registerId: reg?.id ?? null });
  }
  return { id: doc.id, docNo: doc.docNo ?? "", total: total.toFixed(2), paid, items: input.lines.length };
}

/** Cancelling a purchase / undoing its receipt (Purchases › Revert receipt / Cancel purchase). */
export const purchaseStatusSchema = z.object({ id: z.coerce.number().int(), to: z.enum(["ordered", "cancelled"]), reason: z.string().trim().nullable().default(null),
  // cancelling a paid purchase: the money comes back from the supplier, stays as their advance, or pays their other bills
  money: z.enum(["refund", "advance", "apply"]).default("refund") });

/**
 * received → ordered (undo receipt) or → cancelled, inside the caller's transaction. Received stock is reversed (blocked
 * if a batch is used); a purchase with an open return is refused. Cancelling a paid purchase releases its payments as
 * `money` says (releaseDocumentPayments): refund (mirror payment, the supplier pays it back), advance (their wallet),
 * or apply (their other received purchases, oldest first).
 */
export async function changePurchaseStatusTx(tx: Tx, session: Session, { id, to, reason, money }: z.infer<typeof purchaseStatusSchema>) {
  const bid = session.business!.id;
  const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status === "cancelled") throw new AppError("Already cancelled");
  if (doc.status === "received" || doc.status === "partially_received") await assertOpenPeriod(tx, bid, doc.docDate);
  if (to === "cancelled" && !can(session, "purchase.delete")) throw new AppError("You need permission: purchase.delete");
  const [ret] = await tx.select({ docNo: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.parentId, id), eq(s.documents.type, "purchase_return"), sql`${s.documents.status} <> 'cancelled'`)).limit(1);
  if (ret) throw new AppError(`This purchase has a return (${ret.docNo}) — cancel the return first`, undefined, "CONFLICT");
  if (to === "cancelled" && new Decimal(doc.paidTotal).gt(0)) {
    const deal = await liveDealOf(tx, id);
    if (deal) throw new AppError(`Investors paid part of this purchase (${deal.dealNo}) — use Undo investment first`, undefined, "CONFLICT");
  }
  if ((doc.status === "received" || doc.status === "partially_received")) {
    if (!can(session, "purchase.revert_receipt")) throw new AppError("You need permission: purchase.revert_receipt");
    await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
    await tx.update(s.documentLines).set({ quantityReceived: null }).where(eq(s.documentLines.documentId, id));
    await rebillPurchase(tx, id, "ordered"); // back to the ordered quantities and totals (H1)
  }
  // whatever is still allocated after the rebill (money held back from a short receipt may be back on it) is released
  const released = to === "cancelled" ? await releaseDocumentPayments(tx, { id, contactId: doc.contactId, type: "purchase" }, money, false, session) : null;
  if (released) await refreshPaid(tx, id);
  // the first receipt moved doc_date to the receipt date (receivePurchaseTx); undoing it puts the order date back
  // meta as rebillPurchase left it (its money held back from a short receipt may have come back onto the bill)
  const [fresh] = await tx.select({ meta: s.documents.meta }).from(s.documents).where(eq(s.documents.id, id));
  const { orderedOn, ...meta } = (fresh?.meta ?? doc.meta) as { orderedOn?: string } & Record<string, unknown>;
  await tx.update(s.documents).set({ status: to, finalisedAt: null, cancelledAt: to === "cancelled" ? new Date() : null, cancelledReason: reason, meta: { ...meta, receipts: [] }, updatedAt: new Date(),
    ...(orderedOn ? { docDate: new Date(orderedOn) } : {}) }).where(eq(s.documents.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase", entityId: id, action: to === "cancelled" ? "cancelled" : "reverted_to_ordered", changes: { reason, ...(released && new Decimal(released.applied).plus(released.kept).plus(released.refunded).gt(0) ? { money, ...released } : {}) } });
  return { id, status: to };
}

/**
 * Rewrite a purchase that is not in stock (status `ordered`) from the form: header, totals and lines. Investors' money on
 * it sets a floor under the total. The caller holds the document row lock.
 */
export async function rewriteOrderedPurchaseTx(tx: Tx, session: Session, id: number, input: z.infer<typeof headerSchema>) {
  const { lines, totals, header } = await buildPurchase(tx, session, input, id);
  const deal = await liveDealOf(tx, id);
  if (deal && new Decimal(totals.grandTotal).lt(new Decimal(deal.investorTotal).minus(0.005))) throw new AppError(`Investors pay ${new Decimal(deal.investorTotal).toFixed(2)} of this purchase (${deal.dealNo}) — the total can't go below that. Undo the investment first.`);
  // Lines the stock ledger points at (a receipt, even one reverted since) are never deleted: they move to a
  // purchase_revision record (drizzle/0099), like an edited sale's (sale_revision). Lines no ledger row names just go.
  const [refd] = await tx.execute<{ yes: boolean }>(sql`select exists (select 1 from stock_movements where document_line_id in (select id from document_lines where document_id = ${id}))
    or exists (select 1 from stock_layers where source_line_id in (select id from document_lines where document_id = ${id})) as yes`);
  if (refd?.yes) {
    const [d] = await tx.select().from(s.documents).where(eq(s.documents.id, id));
    const [rev] = await tx.insert(s.documents).values({
      publicId: ulid(), businessId: d!.businessId, locationId: d!.locationId, contactId: d!.contactId, type: "purchase_revision", status: "superseded", parentId: id,
      docDate: d!.docDate, subtotal: d!.subtotal, taxAmount: d!.taxAmount, discountAmount: d!.discountAmount, grandTotal: d!.grandTotal, createdBy: session.user.id,
      meta: { revisionOf: id, docNo: d!.docNo, editedAt: new Date().toISOString() },
    }).returning({ id: s.documents.id });
    await tx.update(s.documentLines).set({ documentId: rev!.id }).where(eq(s.documentLines.documentId, id));
  } else await tx.delete(s.documentLines).where(eq(s.documentLines.documentId, id));
  await tx.update(s.documents).set({ ...header, ...totals, updatedAt: new Date() }).where(eq(s.documents.id, id));
  await insertLines(tx, session.business!.id, id, lines);
  await refreshPaid(tx, id);
  return totals;
}

/**
 * Edit a fully received purchase in one step (docs/modules/purchases.md "Edit a received purchase"): its stock comes out
 * (changePurchaseStatusTx → ordered), the form's header and lines are written, and every line is received again on the
 * form's date with the batch / expiry / serials its item had before. Allowed inside Settings › Business "Edit / delete
 * bills for (days)", while none of its stock is used (sold, moved, returned), with no open return or investors' money,
 * and not below what was already paid. Needs purchase.update + purchase.revert_receipt + purchase.receive.
 */
export async function editReceivedPurchaseTx(tx: Tx, session: Session, doc: typeof s.documents.$inferSelect, input: z.infer<typeof headerSchema>) {
  const bid = session.business!.id, id = doc.id;
  if (!can(session, "purchase.revert_receipt") || !can(session, "purchase.receive")) throw new AppError("Editing a received purchase takes its stock out and in again — you need permission to revert and receive purchases");
  const days = editDaysOf(session);
  if (!inEditWindow(doc.finalisedAt ?? doc.docDate, days)) throw new AppError(editWindowMessage(days, "purchase"), undefined, "CONFLICT");
  const deal = await liveDealOf(tx, id);
  if (deal) throw new AppError(`Investors paid part of this purchase (${deal.dealNo}) — use Undo investment first`, undefined, "CONFLICT");
  const used = await tx.execute<{ n: number }>(sql`select count(*)::int as n from stock_layers where source_document_id = ${id} and qty_remaining < qty_in`);
  if (Number(used[0]?.n) > 0) throw new AppError("Some of this stock is already sold or used, so the purchase can't be edited. Make a return to the supplier, or a new purchase for the difference.", undefined, "CONFLICT");
  // what each item came in as, to receive it again the same way
  const before = await tx.select({ variationId: s.documentLines.variationId, quantity: s.documentLines.quantity, lotNumber: s.documentLines.lotNumber, mfgDate: s.documentLines.mfgDate, expiryDate: s.documentLines.expiryDate, serials: s.documentLines.serialNumbers })
    .from(s.documentLines).where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo);
  const orderedOn = (doc.meta as { orderedOn?: string }).orderedOn ?? null;

  await changePurchaseStatusTx(tx, session, purchaseStatusSchema.parse({ id, to: "ordered", reason: "Edited after receipt" }));
  await rewriteOrderedPurchaseTx(tx, session, id, input);

  const now = await tx.select({ id: s.documentLines.id, lineNo: s.documentLines.lineNo, variationId: s.documentLines.variationId, quantity: s.documentLines.quantity, name: s.products.name, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry })
    .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo);
  const left = [...before];
  const lines = now.map((l) => {
    const k = left.findIndex((b) => b.variationId === l.variationId);
    const was = k >= 0 ? left.splice(k, 1)[0]! : null;
    if (!was && (l.trackBatches || l.trackExpiry)) throw new AppError(`${l.name} is new on this purchase and needs a batch / expiry. Save the purchase without it, then add it as a new purchase.`, "lines");
    // serial-tracked units come back with their numbers while the quantity is unchanged
    const serials = was?.serials?.length && new Decimal(was.quantity).eq(l.quantity) ? was.serials : undefined;
    return { lineId: l.id, quantity: Number(l.quantity), unitCost: null, lotNumber: was?.lotNumber ?? null, mfgDate: was?.mfgDate ? String(was.mfgDate).slice(0, 10) : null, expiryDate: was?.expiryDate ? String(was.expiryDate).slice(0, 10) : null, updateSellPrice: null, serials };
  });
  await receivePurchaseTx(tx, session, receiveSchema.parse({ id, receivedAt: input.docDate, lines }));
  // the order date stays the one the purchase was first ordered on
  if (orderedOn) await tx.execute(sql`update documents set meta = jsonb_set(meta, '{orderedOn}', to_jsonb(${orderedOn}::text)) where id = ${id}`);
  const [after] = await tx.select({ grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, id));
  if (after && new Decimal(after.paidTotal).gt(new Decimal(after.grandTotal).plus(0.005))) throw new AppError(`${new Decimal(after.paidTotal).toFixed(2)} is already paid to the supplier — the new total (${new Decimal(after.grandTotal).toFixed(2)}) can't be below that. Remove a payment first.`, undefined, "CONFLICT");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase", entityId: id, action: "edited_after_receipt", changes: { grandTotal: after?.grandTotal } });
  return { id, docNo: doc.docNo };
}
