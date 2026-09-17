import { sql, eq, and, inArray } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import type { Tx } from "./stock";
import { resolveLineTax, supplyTypeFor, type SupplyType } from "./tax";
import { nextNumber } from "./numbering";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";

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
export type HeaderInput = { discountType?: "fixed" | "percentage" | null; discountValue?: string | number | null; shippingCharges?: string | number | null; otherCharges?: Array<{ label: string; amount: string | number }> | null; roundToWhole?: boolean };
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
export type ComputedLine = Awaited<ReturnType<typeof computeLine>>;

export function computeTotals(lines: ComputedLine[], h: HeaderInput) {
  const subtotal = lines.reduce((a, l) => a.plus(l.lineTotal), new Decimal(0));
  const lineTax = lines.reduce((a, l) => a.plus(l.lineTax), new Decimal(0));
  const discount = h.discountType === "percentage" ? subtotal.mul(D(h.discountValue)).div(100) : D(h.discountValue);
  const shipping = D(h.shippingCharges);
  const other = (h.otherCharges ?? []).filter((c) => c.label && D(c.amount).gt(0)).map((c) => ({ label: c.label, amount: s4(D(c.amount)) }));
  const otherSum = other.reduce((a, c) => a.plus(c.amount), new Decimal(0));
  const raw = subtotal.minus(discount).plus(shipping).plus(otherSum);
  const rounded = h.roundToWhole ? raw.toDecimalPlaces(0) : raw.toDecimalPlaces(2);
  // aggregate tax components across lines
  const comps = new Map<string, { component: string; rate: number; amount: Decimal }>();
  for (const l of lines) for (const c of l.taxBreakup) { const k = `${c.component}:${c.rate}`; const e = comps.get(k) ?? { component: c.component, rate: c.rate, amount: new Decimal(0) }; e.amount = e.amount.plus(c.amount); comps.set(k, e); }
  return {
    subtotal: s4(subtotal), discountType: h.discountType ?? null, discountValue: s4(D(h.discountValue)), discountAmount: s4(discount),
    taxAmount: s4(lineTax), taxBreakup: [...comps.values()].map((c) => ({ ...c, amount: s4(c.amount) })),
    shippingCharges: s4(shipping), otherCharges: other, roundOff: s4(rounded.minus(raw)), grandTotal: s4(rounded),
  };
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

/** Insert header + lines. Returns document id and inserted line ids (in order). */
export async function insertDocument(tx: Tx, session: Session, args: { type: string; status: string; docType?: string; header: Record<string, unknown>; lines: ComputedLine[]; totals: ReturnType<typeof computeTotals>; docNo?: string | null }) {
  const bid = session.business!.id;
  const docNo = args.docNo ?? (args.docType ? await nextNumber(tx as never, { businessId: bid, locationId: (args.header.locationId as number | null) ?? null, docType: args.docType, fyStartMonth: session.business!.fyStartMonth ?? 4 }) : null);
  const docDate = (args.header.docDate as Date | null | undefined) ?? new Date();
  const [doc] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, type: args.type, status: args.status, docNo, docDate, createdBy: session.user.id, ...args.totals, ...(args.header as object) } as typeof s.documents.$inferInsert).returning({ id: s.documents.id });
  const ids = await insertLines(tx, doc!.id, args.lines);
  return { id: doc!.id, docNo, lineIds: ids };
}

export async function insertLines(tx: Tx, documentId: number, lines: ComputedLine[]) {
  if (!lines.length) return [] as number[];
  const varRows = await tx.select({ id: s.variations.id, productId: s.variations.productId }).from(s.variations).where(inArray(s.variations.id, lines.map((l) => l.variationId)));
  const pmap = new Map(varRows.map((v) => [v.id, v.productId]));
  const rows = await tx.insert(s.documentLines).values(lines.map((l) => {
    const productId = pmap.get(l.variationId); if (!productId) throw new AppError(`Unknown product on line ${l.lineNo}`);
    const { lineTax: _t, lineExc: _e, ...rest } = l; void _t; void _e;
    return { ...rest, documentId, productId, quantityOrdered: l.quantity };
  })).returning({ id: s.documentLines.id });
  return rows.map((r) => r.id);
}

/** Recompute paid_total / payment_status from allocations (same transaction as the payment). */
export async function refreshPaid(tx: Tx, documentId: number) {
  await tx.execute(sql`update documents d set paid_total = coalesce((select sum(amount) from payment_allocations where document_id = d.id), 0),
    payment_status = case when coalesce((select sum(amount) from payment_allocations where document_id = d.id), 0) >= d.grand_total - 0.005 then 'paid'
                          when coalesce((select sum(amount) from payment_allocations where document_id = d.id), 0) > 0 then 'partial' else 'due' end,
    updated_at = now() where d.id = ${documentId}`);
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
