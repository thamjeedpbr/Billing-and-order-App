import { TAX_CLASS_EXPR } from "./tax-class";
import { sql, eq, and, inArray } from "drizzle-orm";
import Decimal from "decimal.js";
import { taxSystemOf } from "@/lib/tax-system";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import type { Tx } from "./stock";
import { resolveLineTax, supplyTypeFor, type SupplyType } from "./tax";
import { nextNumber } from "./numbering";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { assertOpenPeriod } from "./period-lock";
import { linkBusiness, publicToken } from "@/lib/db/tenant";
import { syncPaidCommissions } from "./commissions";

/**
 * Shared document maths (docs/06 §1–2): line discount → exc price → tax (dynamic engine) → inc price → line total;
 * header discount, shipping, other charges, round-off → grand total. All decimal.js; stored as strings.
 */
export type LineInput = {
  variationId: number; quantity: string | number; unitPrice: string | number; priceMode: "inclusive" | "exclusive";
  discountType?: "fixed" | "percentage" | null; discountValue?: string | number | null;
  taxCategoryId?: number | null; description?: string | null; note?: string | null;
  lotNumber?: string | null; mfgDate?: string | null; expiryDate?: string | null; sellPriceInc?: string | number | null; unitId?: number | null;
};
export type HeaderInput = { discountType?: "fixed" | "percentage" | null; discountValue?: string | number | null; shippingCharges?: string | number | null; otherCharges?: Array<{ label: string; amount: string | number }> | null; roundToWhole?: boolean;
  /** false = the bill discount is taken off after tax (documents billed before 2026-10-14 — their returns follow them). */
  discountReducesTax?: boolean;
  /** VAT businesses: shipping and other charges are VAT-inclusive at the rate of the principal supply (chargesTaxedFor). */
  chargesTaxed?: boolean };

/** Charges carry VAT in a VAT business (the principal supply's rate, as the ZATCA / PINT e-invoice puts them); under GST they stay untaxed. */
export const chargesTaxedFor = (b: Parameters<typeof taxSystemOf>[0]) => taxSystemOf(b) === "vat";
export type TaxCtx = { businessId: number; locationId: number | null; supplyType: SupplyType; customerType: "registered" | "unregistered"; date?: string };

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();

export async function computeLine(tx: Tx, ctx: TaxCtx, l: LineInput, lineNo: number) {
  const qty = D(l.quantity); if (qty.lte(0)) throw new AppError(`Line ${lineNo}: quantity must be positive`);
  const before = D(l.unitPrice); if (before.lt(0)) throw new AppError(`Line ${lineNo}: price cannot be negative`);
  const disc = l.discountType === "percentage" ? before.mul(D(l.discountValue)).div(100) : D(l.discountValue);
  const afterDisc = Decimal.max(before.minus(disc), 0);
  const tax = await resolveLineTax(tx as never, { businessId: ctx.businessId, taxCategoryId: l.taxCategoryId ?? null, price: afterDisc.toString(), taxMode: l.priceMode, supplyType: ctx.supplyType, customerType: ctx.customerType, locationId: ctx.locationId, date: ctx.date });
  const exc = D(tax.taxableExc), unitTax = D(tax.taxTotal), inc = D(tax.priceInc);
  const rate = tax.components.reduce((a, c) => a + c.rate, 0);
  return {
    lineNo, variationId: l.variationId, description: l.description ?? null, note: l.note ?? null, unitId: l.unitId ?? null,
    quantity: s4(qty), unitPriceBeforeDiscount: s4(before), lineDiscountType: l.discountType ?? null, lineDiscountValue: s4(D(l.discountValue)),
    unitPriceExc: s4(exc), taxCategoryId: l.taxCategoryId ?? null, taxRate: String(rate), unitTax: s4(unitTax),
    taxBreakup: tax.components.map((c) => ({ ...c, amount: s4(D(c.amount).mul(qty)) })),
    unitPriceInc: s4(inc), lineTotal: s4(inc.mul(qty)), lineTax: s4(unitTax.mul(qty)), lineExc: s4(exc.mul(qty)),
    lotNumber: l.lotNumber || null, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null,
    sellPriceInc: l.sellPriceInc != null && l.sellPriceInc !== "" ? s4(D(l.sellPriceInc)) : null,
  };
}
/** Which way a stored line was priced: the discounted unit price equals its inc-tax price (inclusive) or its ex-tax price (exclusive). */
export function storedPriceMode(l: { unitPriceBeforeDiscount: string; lineDiscountType: string | null; lineDiscountValue: string | null; unitPriceInc: string; unitPriceExc: string }): "inclusive" | "exclusive" {
  const before = D(l.unitPriceBeforeDiscount);
  const disc = l.lineDiscountType === "percentage" ? before.mul(D(l.lineDiscountValue)).div(100) : l.lineDiscountType ? D(l.lineDiscountValue) : new Decimal(0);
  const after = Decimal.max(before.minus(disc), 0);
  return after.minus(l.unitPriceInc).abs().lte(after.minus(l.unitPriceExc).abs()) ? "inclusive" : "exclusive";
}
/** A stored line's price and discount as the counter works with them, tax included; an office line priced before tax is handed over as its equal. */
export function inclusivePrice(l: Parameters<typeof storedPriceMode>[0]): { unitPrice: number; discountValue: number } {
  if (storedPriceMode(l) === "inclusive" || !(Number(l.unitPriceExc) > 0)) return { unitPrice: Number(l.unitPriceBeforeDiscount), discountValue: Number(l.lineDiscountValue) };
  const f = D(l.unitPriceInc).div(l.unitPriceExc);
  return { unitPrice: D(l.unitPriceBeforeDiscount).mul(f).toDecimalPlaces(4).toNumber(), discountValue: l.lineDiscountType === "fixed" ? D(l.lineDiscountValue).mul(f).toDecimalPlaces(4).toNumber() : Number(l.lineDiscountValue) };
}
/**
 * A stored line's own discount as a receipt shows it, tax included: the unit price before it, what came off the whole
 * quantity, and "10%" when it was a percentage. Null without one.
 */
export function lineDiscountInc(l: Parameters<typeof storedPriceMode>[0] & { quantity: string; taxRate: string }): { price: string; off: string; label: string | null } | null {
  if (!l.lineDiscountType || !D(l.lineDiscountValue).gt(0)) return null;
  const price = D(l.unitPriceBeforeDiscount).mul(storedPriceMode(l) === "inclusive" ? 1 : D(l.taxRate).div(100).plus(1));
  const off = price.minus(D(l.unitPriceInc)).mul(D(l.quantity));
  if (off.lt(0.005)) return null;
  return { price: price.toFixed(2), off: off.toFixed(2), label: l.lineDiscountType === "percentage" ? `${Number(l.lineDiscountValue)}%` : null };
}
export type ComputedLine = Awaited<ReturnType<typeof computeLine>>;

export function computeTotals(lines: ComputedLine[], h: HeaderInput) {
  const subtotal = lines.reduce((a, l) => a.plus(l.lineTotal), new Decimal(0));
  const lineTax = lines.reduce((a, l) => a.plus(l.lineTax), new Decimal(0));
  const discount = h.discountType === "percentage" ? subtotal.mul(D(h.discountValue)).div(100) : D(h.discountValue);
  if (discount.lt(0) || discount.gt(subtotal)) throw new AppError("Discount cannot be more than the items total", "discountValue");
  const shipping = D(h.shippingCharges);
  const other = (h.otherCharges ?? []).filter((c) => c.label && D(c.amount).gt(0)).map((c) => ({ label: c.label, amount: s4(D(c.amount)) }));
  const otherSum = other.reduce((a, c) => a.plus(c.amount), new Decimal(0));
  const raw = subtotal.minus(discount).plus(shipping).plus(otherSum);
  const rounded = h.roundToWhole ? raw.toDecimalPlaces(0) : raw.toDecimalPlaces(2);
  // A bill-level discount shown on the invoice lowers the taxable value (GST §15(3)): every line gives up the same share
  // of its tax-inclusive total, so its tax drops by that share and the grand total is unchanged. Lines keep their own
  // figures; the document's tax_amount / tax_breakup are the payable tax, and taxDiscountFactor() reads it back.
  const keep = h.discountReducesTax !== false && discount.gt(0) && subtotal.gt(0) ? new Decimal(1).minus(discount.div(subtotal)) : new Decimal(1);
  // aggregate tax components across lines
  const comps = new Map<string, { component: string; rate: number; amount: Decimal }>();
  for (const l of lines) for (const c of l.taxBreakup) { const k = `${c.component}:${c.rate}`; const e = comps.get(k) ?? { component: c.component, rate: c.rate, amount: new Decimal(0) }; e.amount = e.amount.plus(c.amount); comps.set(k, e); }
  // The tax a bill charges is money: each component is rounded to the cent and the bill's tax is the sum of those
  // (review L2), so the tax ledger, the printed bill and the tax return carry the same 2-dp figure. The sub-cent left
  // over stays in the taxable value (grand total − tax), not in a tax ledger no return can pay.
  const breakup = [...comps.values()].map((c) => ({ ...c, amount: c.amount.mul(keep).toDecimalPlaces(2) }));
  // VAT on the charges: they belong to the principal supply (the rate group with the largest value after the bill
  // discount, ties to the first — the same pick as the ZATCA XML, zatca/fit.ts), VAT-inclusive, rounded to 2 dp. The
  // grand total does not change; the VAT inside the charges moves from "charges collected" to output tax.
  let chargesTax = new Decimal(0), chargesTaxRate = new Decimal(0);
  const chargesInc = shipping.plus(otherSum);
  if (h.chargesTaxed && chargesInc.gt(0)) {
    const groups = new Map<string, { rate: Decimal; sum: Decimal; comps: Map<string, Decimal> }>();
    for (const l of lines) {
      const rate = D(l.lineTax).gt(0) ? D(l.taxRate) : new Decimal(0);
      // untaxed lines group by category (zero-rated and exempt are separate supplies, as in the XML)
      const k = rate.gt(0) ? rate.toFixed(2) : `0|${l.taxCategoryId ?? ""}`;
      const g = groups.get(k) ?? { rate, sum: new Decimal(0), comps: new Map() };
      g.sum = g.sum.plus(l.lineTotal);
      for (const c of l.taxBreakup) g.comps.set(`${c.component}:${c.rate}`, (g.comps.get(`${c.component}:${c.rate}`) ?? new Decimal(0)).plus(c.amount));
      groups.set(k, g);
    }
    const principal = [...groups.values()].sort((a, b) => b.sum.cmp(a.sum))[0];
    if (principal && principal.rate.gt(0)) {
      chargesTaxRate = principal.rate;
      chargesTax = chargesInc.minus(chargesInc.div(principal.rate.div(100).plus(1))).toDecimalPlaces(2);
      // split over the principal's components (one "VAT" component in practice) by their share of its tax, to the cent
      const parts = [...principal.comps.entries()]; const whole = parts.reduce((a, [, v]) => a.plus(v), new Decimal(0));
      let left = chargesTax;
      parts.forEach(([k, v], i) => {
        const amt = i === parts.length - 1 ? left : (whole.gt(0) ? chargesTax.mul(v).div(whole).toDecimalPlaces(2) : new Decimal(0));
        left = left.minus(amt);
        const e = breakup.find((c) => `${c.component}:${c.rate}` === k)!; e.amount = e.amount.plus(amt);
      });
    }
  }
  const taxAmount = breakup.length ? breakup.reduce((a, c) => a.plus(c.amount), new Decimal(0)) : lineTax.mul(keep).toDecimalPlaces(2).plus(chargesTax);
  return {
    subtotal: s4(subtotal), discountType: h.discountType ?? null, discountValue: s4(D(h.discountValue)), discountAmount: s4(discount),
    taxAmount: s4(taxAmount), taxBreakup: breakup.map((c) => ({ ...c, amount: s4(c.amount) })),
    shippingCharges: s4(shipping), otherCharges: other, roundOff: s4(rounded.minus(raw)), grandTotal: s4(rounded),
    chargesTax: s4(chargesTax), chargesTaxRate: s4(chargesTaxRate),
  };
}

/**
 * Share of each line's tax (and taxable value) a document actually charges: tax_amount ÷ Σ line tax. 1 for documents
 * without a bill discount and for those billed before the discount reduced GST; (1 − discount ÷ subtotal) after.
 */
export function taxDiscountFactor(d: { taxAmount: string | number; chargesTax?: string | number | null; taxBreakup?: unknown }, lines: Array<{ quantity: string | number; unitTax: string | number }>) {
  const lt = lines.reduce((a, l) => a.plus(D(l.quantity).mul(D(l.unitTax))), new Decimal(0));
  if (!lt.gt(0.0001)) return new Decimal(1);
  // the VAT on charges is in tax_amount but on no line
  const onLines = D(d.taxAmount).minus(D(d.chargesTax));
  // tax is rounded to the cent per component (review L2): a gap within half a cent per component is rounding, not a discount
  const parts = Math.max(Array.isArray(d.taxBreakup) ? d.taxBreakup.length : 0, 1);
  if (onLines.minus(lt).abs().lte(new Decimal(0.005).mul(parts).plus(0.0001))) return new Decimal(1);
  return Decimal.min(onLines.div(lt), 1);
}

/** Tax context for a document with a counter-party (supplier/customer) at a location. */
export async function taxContextFor(tx: Tx, businessId: number, locationId: number | null, contactId: number | null, date?: string): Promise<TaxCtx> {
  const loc = locationId ? (await tx.select({ stateCode: s.locations.stateCode }).from(s.locations).where(eq(s.locations.id, locationId)))[0] : null;
  let gstType: string | null = null, partyState: string | null = null;
  if (contactId) {
    const c = (await tx.select({ gstType: s.contacts.gstType }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, businessId))))[0];
    if (!c) throw new AppError("Contact not found", "contactId");
    gstType = c.gstType;
    const addr = (await tx.select({ stateCode: s.contactAddresses.stateCode }).from(s.contactAddresses).where(and(eq(s.contactAddresses.contactId, contactId), eq(s.contactAddresses.isDefaultBilling, true))))[0];
    partyState = addr?.stateCode ?? null;
  }
  return { businessId, locationId, supplyType: supplyTypeFor({ locationStateCode: loc?.stateCode, placeOfSupplyStateCode: partyState, contactGstType: gstType }), customerType: gstType === "regular" || gstType === "composition" ? "registered" : "unregistered", date };
}

/**
 * Idempotency for the counter (docs/05 §Concurrency): the POS sends one key per cart with every attempt. Attempts with
 * the same key are serialised (advisory lock, held to the end of the transaction) and the second one gets the document
 * the first one posted — a double tap or a retry after a lost response never creates a second bill / order.
 */
export async function findByClientKey(tx: Tx, businessId: number, type: string, clientKey: string | null | undefined) {
  if (!clientKey) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${businessId}:${clientKey}`}, 0))`);
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.businessId, businessId), eq(s.documents.type, type), sql`${s.documents.meta}->>'clientKey' = ${clientKey}`, sql`${s.documents.createdAt} > now() - interval '1 day'`)).limit(1);
  return d ?? null;
}

/** Insert header + lines. Returns document id and inserted line ids (in order). */
export async function insertDocument(tx: Tx, session: Session, args: { type: string; status: string; docType?: string; header: Record<string, unknown>; lines: ComputedLine[]; totals: ReturnType<typeof computeTotals>; docNo?: string | null }) {
  const bid = session.business!.id;
  // Ids come from the client: the location must be this business's (location.access_all skips the per-user list).
  const locId = (args.header.locationId as number | null | undefined) ?? null;
  if (locId != null && !(await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, locId), eq(s.locations.businessId, bid))))[0]) throw new AppError("Unknown location", "locationId");
  const docNo = args.docNo ?? (args.docType ? await nextNumber(tx as never, { businessId: bid, locationId: (args.header.locationId as number | null) ?? null, docType: args.docType, fyStartMonth: session.business!.fyStartMonth ?? 4 }) : null);
  const docDate = (args.header.docDate as Date | null | undefined) ?? new Date();
  // nothing new may land in a closed period (back-dated bills / returns / expenses)
  if (args.status !== "draft") await assertOpenPeriod(tx, bid, docDate);
  const [doc] = await tx.insert(s.documents).values({ publicId: publicToken(await linkBusiness(tx, bid), ulid()), businessId: bid, type: args.type, status: args.status, docNo, docDate, createdBy: session.user.id, ...args.totals, ...(args.header as object) } as typeof s.documents.$inferInsert).returning({ id: s.documents.id });
  const ids = await insertLines(tx, bid, doc!.id, args.lines);
  return { id: doc!.id, docNo, lineIds: ids };
}

export async function insertLines(tx: Tx, businessId: number, documentId: number, lines: ComputedLine[]) {
  if (!lines.length) return [] as number[];
  // Scoped to the business: a variation id from another tenant is "unknown", never resolved.
  const varRows = await tx.select({ id: s.variations.id, productId: s.variations.productId, sellPriceInc: s.variations.sellPriceInc }).from(s.variations).where(and(eq(s.variations.businessId, businessId), inArray(s.variations.id, lines.map((l) => l.variationId))));
  const pmap = new Map(varRows.map((v) => [v.id, v.productId]));
  const rows = await tx.insert(s.documentLines).values(lines.map((l) => {
    const productId = pmap.get(l.variationId); if (!productId) throw new AppError(`Unknown product on line ${l.lineNo}`);
    const { lineTax: _t, lineExc: _e, ...rest } = l; void _t; void _e;
    return { ...rest, documentId, productId, quantityOrdered: l.quantity };
  })).returning({ id: s.documentLines.id });
  await freezeTaxClass(tx, documentId);
  await saveGroupSaving(tx, documentId, lines, new Map(varRows.map((v) => [v.id, v.sellPriceInc])));
  return rows.map((r) => r.id);
}

/** What the lines cost less than at the normal selling price, never below 0 for any line. */
export function groupSavingOf(lines: Array<{ variationId: number; quantity: string; lineTotal: string }>, normal: Map<number, string>) {
  return lines.reduce((a, l) => a.plus(Decimal.max(D(normal.get(l.variationId)).mul(D(l.quantity)).minus(D(l.lineTotal)), 0)), new Decimal(0));
}
/** A bill on a price group keeps what it saved, as of billing, for the "You saved" line on the print (modules/pricing.md). */
async function saveGroupSaving(tx: Tx, documentId: number, lines: Parameters<typeof groupSavingOf>[0], normal: Map<number, string>) {
  const [d] = await tx.select({ type: s.documents.type, priceGroupId: s.documents.priceGroupId }).from(s.documents).where(eq(s.documents.id, documentId));
  if (!d || (d.type !== "sale" && d.type !== "sales_order")) return;
  const saved = d.priceGroupId == null ? new Decimal(0) : groupSavingOf(lines, normal);
  await tx.update(s.documents).set({ meta: saved.gt(0) ? sql`${s.documents.meta} || ${JSON.stringify({ groupSaving: saved.toFixed(2) })}::jsonb` : sql`${s.documents.meta} - 'groupSaving'` }).where(eq(s.documents.id, documentId));
}

/** The same for a document whose lines were changed in place (order-edit.ts): worked out again from all that is on it. */
export async function refreshGroupSaving(tx: Tx, documentId: number) {
  const rows = await tx.select({ variationId: s.documentLines.variationId, quantity: s.documentLines.quantity, lineTotal: s.documentLines.lineTotal, normal: s.variations.sellPriceInc })
    .from(s.documentLines).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).where(eq(s.documentLines.documentId, documentId));
  await saveGroupSaving(tx, documentId, rows, new Map(rows.map((r) => [r.variationId, r.normal])));
}

/** Store each line's VAT-return class as of posting (review M13, tax-class.ts) — the category and contact as they are now. */
export async function freezeTaxClass(tx: Tx, documentId: number) {
  await tx.execute(sql`update document_lines dl set tax_class = ${TAX_CLASS_EXPR}
    from documents d left join contacts c on c.id = d.contact_id, document_lines x left join tax_categories tc on tc.id = x.tax_category_id
    where d.id = ${documentId} and dl.document_id = d.id and x.id = dl.id`);
}

/**
 * Recompute paid_total / payment_status (same transaction as the payment). "Paid" = settled: money allocated to the
 * document plus credit-note value set against it — a return's `meta.creditApplied` counts on the return itself and on
 * its parent invoice/bill. What is left of a return (total − refund − applied) is the contact's open credit.
 */
export async function refreshPaid(tx: Tx, documentId: number) {
  await tx.execute(sql`
    with p as (
      select d.id,
        -- a cancelled document (or an edit's revision record) keeps its payments and their refunds allocated (payment-reverse.ts): it reads as unpaid
        case when d.status in ('cancelled', 'superseded') then 0 else coalesce((select sum(amount) from payment_allocations where document_id = d.id), 0) end
        + case when d.type in ('sale_return', 'purchase_return') then coalesce((d.meta->>'creditApplied')::numeric, 0)
               else coalesce((select sum((r.meta->>'creditApplied')::numeric) from documents r where r.parent_id = d.id and r.type in ('sale_return', 'purchase_return') and r.status = 'final'), 0) end
        -- an expense put on a contact's account (expense-credit.ts) is settled by its journal, not by money
        + case when d.type = 'expense' and d.status <> 'cancelled' then coalesce((d.meta->>'onAccount')::numeric, 0) else 0 end as paid
      from documents d where d.id = ${documentId})
    update documents d set paid_total = p.paid,
      payment_status = case when p.paid >= d.grand_total - 0.005 then 'paid' when p.paid > 0 then 'partial' else 'due' end,
      updated_at = now() from p where d.id = p.id`);
  // an order reads as its bill does: money received on the bill later shows on the order too (docs/modules/sales-orders.md)
  await tx.execute(sql`update documents o set paid_total = i.paid_total, payment_status = i.payment_status, updated_at = now()
    from documents i where i.id = ${documentId} and i.type = 'sale' and i.status = 'final' and o.parent_id = i.id and o.type = 'sales_order' and o.status = 'invoiced'`);
  // commission "when paid" follows the money (modules/commissions.md) — a no-op unless the business has such a rule
  await syncPaidCommissions(tx, documentId);
}

/**
 * A return's value first clears what is still owed on its invoice/bill; only the rest stays as the contact's credit.
 * Call after any refund on the return was recorded. Both documents must already be row-locked by the caller.
 */
export async function applyReturnCredit(tx: Tx, returnId: number, parentId: number) {
  const [r] = await tx.execute<{ credit: string; due: string }>(sql`select
      (select grand_total - coalesce((select sum(amount) from payment_allocations where document_id = ${returnId}), 0) from documents where id = ${returnId}) as credit,
      (select greatest(grand_total - paid_total, 0) from documents where id = ${parentId}) as due`);
  const applied = Decimal.max(Decimal.min(D(r?.credit), D(r?.due)), 0);
  await tx.execute(sql`update documents set meta = meta || ${JSON.stringify({ creditApplied: applied.toFixed(4) })}::jsonb where id = ${returnId}`);
  await refreshPaid(tx, returnId);
  await refreshPaid(tx, parentId);
  return applied.toFixed(2);
}

/** Parse `lines[i].field` + `other[i].label/amount` from a FormData into structured input. */
export function parseLinesForm(fd: FormData) {
  const lines: Record<number, Record<string, string>> = {}; const other: Record<number, Record<string, string>> = {};
  for (const [k, v] of fd.entries()) {
    let m = k.match(/^lines\[(\d+)\]\.(\w+)$/); if (m) { (lines[Number(m[1])] ??= {})[m[2]!] = String(v); continue; }
    m = k.match(/^other\[(\d+)\]\.(\w+)$/); if (m) (other[Number(m[1])] ??= {})[m[2]!] = String(v);
  }
  return { lines: Object.keys(lines).map(Number).sort((a, b) => a - b).map((i) => lines[i]!), other: Object.values(other).map((o) => ({ label: o.label ?? "", amount: o.amount ?? "0" })) };
}
