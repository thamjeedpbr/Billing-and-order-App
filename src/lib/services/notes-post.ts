import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { atLocalDate } from "@/lib/dates";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine } from "@/lib/auth/locations";
import { applyReturnCredit, computeTotals, insertDocument, refreshPaid, type ComputedLine } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { syncDocumentCommissions } from "./commissions";
import { assertZatcaReady, zatcaPhase2On, zatcaSignTx } from "./zatca";
import { queueAspTx } from "./asp";
import type { Tx } from "./stock";
import { assertRefundCap } from "./refund-cap";
import { returnPointsTx } from "./loyalty-pay";

/**
 * docs/36 Phase B (D1, D2) — a change of price on a final bill without goods moving (docs/mockups/zatca-phase-b.html):
 *  - credit note (price only): a `sale_return` with `meta.priceOnly`, lines pointing at the bill's lines
 *    (`source_line_id`), no stock, `quantity_returned` untouched;
 *  - debit note: a `sale` with `sub_type = 'debit'` and `parent_id` = the bill, numbered DBN-; it is a sale of its own
 *    (reports, customer balance), with no stock.
 * Each note line is quantity 1 at the amount of the change (reports multiply quantity × price), in the VAT rate of the
 * bill line it changes. With ZATCA Phase 2 on both are signed into the chain and cleared / reported like the bill.
 */
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const money = z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Cannot be negative"));

/** Why a note is made — the words go on the note (ZATCA KSA-10, BR-KSA-17). "other" takes the typed text. */
export const CREDIT_REASONS = {
  price_lower: "Price agreed lower",
  discount: "Discount after sale",
  damaged_kept: "Damaged, customer kept it",
  short_delivery: "Less delivered than billed",
  service_short: "Service not fully given",
  other: "Other",
} as const;
export const DEBIT_REASONS = {
  price_higher: "Price agreed higher",
  extra_charge: "Extra charge",
  more_delivered: "More delivered than billed",
  other: "Other",
} as const;

const reasonText = (map: Record<string, string>, key: string, text: string | null) => {
  if (key === "other") { if (!text?.trim()) throw new AppError("Type the reason", "reasonText"); return text.trim(); }
  const r = map[key]; if (!r) throw new AppError("Pick a reason", "reason"); return r;
};

export const priceCreditSchema = z.object({
  saleId: z.coerce.number().int(), docDate: z.string().min(1),
  reason: z.string().min(1, "Pick a reason"), reasonText: z.string().trim().nullable().default(null),
  /** by item: an amount (incl. VAT) off each line; whole bill: one amount spread over the lines by what is left of them */
  mode: z.enum(["lines", "whole"]).default("lines"),
  lines: z.array(z.object({ lineId: z.coerce.number().int(), amount: money })).default([]),
  wholeAmount: money.default(0),
  /** owe: off this bill's balance first, the rest is credit · refund: money back now · credit: all of it kept as credit */
  settle: z.enum(["owe", "refund", "credit"]).default("owe"),
  paymentMethodId: optInt, accountId: optInt,
});
export const debitNoteSchema = z.object({
  saleId: z.coerce.number().int(), docDate: z.string().min(1),
  reason: z.string().min(1, "Pick a reason"), reasonText: z.string().trim().nullable().default(null),
  lines: z.array(z.object({ lineId: z.coerce.number().int(), amount: money, description: z.string().trim().nullable().default(null) })).default([]),
  /** owe: added to what the customer owes · pay: paid now */
  settle: z.enum(["owe", "pay"]).default("owe"),
  paymentMethodId: optInt, accountId: optInt,
});

type BillLine = typeof s.documentLines.$inferSelect;

/** A bill the session may change with a note: final, this business, in the user's shops. Row-locked. */
async function billForNote(tx: Tx, session: Session, saleId: number) {
  const bid = session.business!.id;
  const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, saleId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
  if (!sale) throw new AppError("Invoice not found");
  if (sale.subType === "debit") throw new AppError("This is a debit note — make the change on the bill it belongs to");
  const mine = sale.locationId == null || can(session, "location.access_all") || session.locationIds.includes(sale.locationId);
  if (!mine || !(can(session, "sale.view_all") || sale.createdBy === session.user.id)) throw new AppError("Invoice not found");
  const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, sale.id)).orderBy(s.documentLines.lineNo).for("update");
  return { sale, lines };
}

/**
 * What is left of each bill line to lower (incl. VAT): its total after the bill discount, less the part returned, less
 * earlier price-only credit notes, plus earlier debit notes on it.
 */
export async function lineValuesLeft(tx: Tx, sale: { id: number; subtotal: string; discountAmount: string }, lines: BillLine[]) {
  const sub = new Decimal(sale.subtotal);
  const factor = sub.gt(0) ? Decimal.max(Decimal.min(sub.minus(sale.discountAmount).div(sub), 1), 0) : new Decimal(1);
  const notes = await tx.execute<{ source_line_id: number; credit: string; debit: string }>(sql`
    select dl.source_line_id,
      coalesce(sum(dl.line_total) filter (where d.type = 'sale_return'), 0)::text as credit,
      coalesce(sum(dl.line_total) filter (where d.type = 'sale'), 0)::text as debit
      from document_lines dl join documents d on d.id = dl.document_id
     where d.parent_id = ${sale.id} and d.status = 'final'
       and ((d.type = 'sale_return' and d.meta->>'priceOnly' = 'true') or (d.type = 'sale' and d.sub_type = 'debit'))
     group by dl.source_line_id`);
  const by = new Map(notes.map((n) => [Number(n.source_line_id), n]));
  return new Map(lines.map((l) => {
    const qty = new Decimal(l.quantity);
    const kept = qty.gt(0) ? qty.minus(l.quantityReturned).div(qty) : new Decimal(0);
    const n = by.get(l.id);
    const left = new Decimal(l.lineTotal).mul(factor).mul(kept).minus(n?.credit ?? 0).plus(n?.debit ?? 0);
    return [l.id, Decimal.max(left, 0).toDecimalPlaces(2)];
  }));
}

/** One note line: `amount` incl. VAT in the VAT of bill line `l` (its own tax share), quantity 1. */
function noteLine(l: BillLine, amount: Decimal, lineNo: number, description: string | null): ComputedLine {
  const total = new Decimal(l.lineTotal);
  if (total.lte(0)) throw new AppError(`Line ${l.lineNo} was billed at nothing — pick another line`);
  const f = amount.div(total);
  const tax = new Decimal(l.unitTax).mul(l.quantity).mul(f).toDecimalPlaces(4);
  const exc = amount.minus(tax);
  const breakup = l.taxBreakup.map((c) => ({ ...c, amount: new Decimal(c.amount).mul(f).toDecimalPlaces(4).toString() }));
  // the components add up to the line's tax (rounding goes to the largest one)
  const diff = tax.minus(breakup.reduce((a, c) => a.plus(c.amount), new Decimal(0)));
  if (breakup.length && !diff.isZero()) { const big = breakup.reduce((a, c, i) => (new Decimal(c.amount).abs().gt(new Decimal(breakup[a]!.amount).abs()) ? i : a), 0); breakup[big] = { ...breakup[big]!, amount: new Decimal(breakup[big]!.amount).plus(diff).toString() }; }
  const s4 = (d: Decimal) => d.toFixed(4);
  return {
    lineNo, variationId: l.variationId, description, note: null, unitId: l.unitId,
    quantity: "1.0000", unitPriceBeforeDiscount: s4(exc), lineDiscountType: null, lineDiscountValue: "0.0000",
    unitPriceExc: s4(exc), taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, unitTax: s4(tax), taxBreakup: breakup,
    unitPriceInc: s4(amount), lineTotal: s4(amount), lineTax: s4(tax), lineExc: s4(exc),
    lotNumber: null, mfgDate: null, expiryDate: null, sellPriceInc: null,
  } as ComputedLine;
}

const itemName = async (tx: Tx, l: BillLine) => {
  if (l.description) return l.description;
  const [r] = await tx.execute<{ n: string }>(sql`select p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end as n from variations v join products p on p.id = v.product_id where v.id = ${l.variationId}`);
  return r?.n ?? `Line ${l.lineNo}`;
};

/** Spread `amount` over the lines by what is left of each (the last line takes the rounding). */
export function spread(amount: Decimal, left: Array<{ id: number; left: Decimal }>) {
  const pool = left.filter((x) => x.left.gt(0));
  const total = pool.reduce((a, x) => a.plus(x.left), new Decimal(0));
  if (amount.gt(total.plus(0.005))) throw new AppError(`At most ${total.toFixed(2)} is left on this bill to lower`, "wholeAmount");
  let rest = amount;
  return pool.map((x, i) => {
    const part = i === pool.length - 1 ? rest : amount.mul(x.left).div(total).toDecimalPlaces(2);
    rest = rest.minus(part);
    return { lineId: x.id, amount: part };
  }).filter((x) => x.amount.gt(0));
}

async function signNote(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  if (zatcaPhase2On(session.business)) { await assertZatcaReady(tx, bid, id); await zatcaSignTx(tx, bid, id, session.user.id); }
  await queueAspTx(tx, session.business, id);
}

/** Lower the price on a final bill: a credit note with VAT, no stock. */
export async function createPriceCreditTx(tx: Tx, session: Session, input: z.infer<typeof priceCreditSchema>) {
  const bid = session.business!.id;
  const { sale, lines } = await billForNote(tx, session, input.saleId);
  const left = await lineValuesLeft(tx, sale, lines);
  const picks = input.mode === "whole"
    ? spread(new Decimal(input.wholeAmount).toDecimalPlaces(2), lines.map((l) => ({ id: l.id, left: left.get(l.id) ?? new Decimal(0) })))
    : input.lines.map((x) => ({ lineId: x.lineId, amount: new Decimal(x.amount).toDecimalPlaces(2) })).filter((x) => x.amount.gt(0));
  if (!picks.length) throw new AppError(input.mode === "whole" ? "Enter the amount to take off" : "Enter an amount on at least one item", input.mode === "whole" ? "wholeAmount" : undefined);
  const computed: ComputedLine[] = []; const sources: number[] = [];
  for (const p of picks) {
    const l = lines.find((x) => x.id === p.lineId); if (!l) throw new AppError("That item is not on this bill");
    const max = left.get(l.id) ?? new Decimal(0);
    if (p.amount.gt(max.plus(0.005))) throw new AppError(`Line ${l.lineNo}: at most ${max.toFixed(2)} is left to lower`);
    computed.push(noteLine(l, p.amount, computed.length + 1, `${await itemName(tx, l)} — price reduction`)); sources.push(l.id);
  }
  const reason = reasonText(CREDIT_REASONS, input.reason, input.reasonText);
  const totals = computeTotals(computed, { discountType: "fixed", discountValue: 0 });
  const at = atLocalDate(input.docDate, session.business!.timeZone);
  const note = await insertDocument(tx, session, { type: "sale_return", status: "final", docType: "sale_return",
    header: { locationId: sale.locationId, contactId: sale.contactId, parentId: sale.id, docDate: at, finalisedAt: at, notes: reason, meta: { priceOnly: true, reason: input.reason } }, lines: computed, totals });
  for (const [i, src] of sources.entries()) await tx.update(s.documentLines).set({ sourceLineId: src }).where(eq(s.documentLines.id, note.lineIds[i]!));

  if (input.settle === "refund") {
    if (!input.paymentMethodId) throw new AppError("Pick how the money was given back", "paymentMethodId");
    if (!can(session, "sale.return.refund_cash")) throw new AppError("You need permission: sale.return.refund_cash");
    const [rm] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: sale.locationId });
    if (rm?.kind === "credit") throw new AppError("Pick how the money was given back", "paymentMethodId");
    const [m] = await tx.execute<{ received: string; refunded: string }>(sql`select
      coalesce((select sum(amount) from payment_allocations where document_id = ${sale.id}), 0) as received,
      coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id where r.parent_id = ${sale.id} and r.type = 'sale_return' and r.status = 'final' and r.id <> ${note.id}), 0) as refunded`);
    const refundable = Decimal.max(new Decimal(m?.received ?? 0).minus(m?.refunded ?? 0), 0);
    if (new Decimal(totals.grandTotal).gt(refundable.plus(0.005))) throw new AppError(`Only ${refundable.toFixed(2)} was received on this bill — take it off what they owe instead`, "settle");
    // what was paid with points goes back as points, in proportion; the rest is the money handed back now
    const asPoints = await returnPointsTx(tx, session, { sale, noteId: note.id, noteNo: note.docNo, amount: totals.grandTotal, at });
    const cash = new Decimal(totals.grandTotal).minus(asPoints);
    assertRefundCap(session, cash);
    const reg = await openRegisterFor(tx, session.user.id);
    await assertAccountsMine(tx, session, [input.accountId]);
    if (cash.gt(0.004)) {
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: sale.locationId, contactId: sale.contactId, direction: "out", paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? rm?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: cash.toFixed(4), paidAt: at, isRefund: true, note: `Refund ${note.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
      await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: note.id, amount: cash.toFixed(4) });
    }
  } else await returnPointsTx(tx, session, { sale, noteId: note.id, noteNo: note.docNo, amount: totals.grandTotal, afterDue: input.settle === "owe", at });
  if (input.settle === "credit") await refreshPaid(tx, note.id); // all of it stays the customer's open credit
  else await applyReturnCredit(tx, note.id, sale.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale_return", entityId: note.id, action: "created", changes: { sale: sale.id, priceOnly: true, total: totals.grandTotal, reason } });
  await syncDocumentCommissions(tx, session, sale.id);
  await signNote(tx, session, note.id);
  return { id: note.id, docNo: note.docNo, total: totals.grandTotal };
}

/** Charge more on a final bill: a debit note (a sale of its own, DBN-), no stock. */
export async function createDebitNoteTx(tx: Tx, session: Session, input: z.infer<typeof debitNoteSchema>) {
  const bid = session.business!.id;
  const { sale, lines } = await billForNote(tx, session, input.saleId);
  const picks = input.lines.map((x) => ({ ...x, amount: new Decimal(x.amount).toDecimalPlaces(2) })).filter((x) => x.amount.gt(0));
  if (!picks.length) throw new AppError("Enter an amount on at least one line");
  const computed: ComputedLine[] = []; const sources: number[] = [];
  for (const p of picks) {
    const l = lines.find((x) => x.id === p.lineId); if (!l) throw new AppError("That item is not on this bill");
    computed.push(noteLine(l, p.amount, computed.length + 1, p.description || `${await itemName(tx, l)} — price correction`)); sources.push(l.id);
  }
  const reason = reasonText(DEBIT_REASONS, input.reason, input.reasonText);
  const totals = computeTotals(computed, { discountType: "fixed", discountValue: 0 });
  const at = atLocalDate(input.docDate, session.business!.timeZone);
  const note = await insertDocument(tx, session, { type: "sale", status: "final", docType: "sale_debit",
    header: { subType: "debit", locationId: sale.locationId, contactId: sale.contactId, parentId: sale.id, docDate: at, finalisedAt: at, notes: reason, meta: { debitNote: true, reason: input.reason } }, lines: computed, totals });
  for (const [i, src] of sources.entries()) await tx.update(s.documentLines).set({ sourceLineId: src }).where(eq(s.documentLines.id, note.lineIds[i]!));
  if (input.settle === "pay") {
    if (!input.paymentMethodId) throw new AppError("Pick how it was paid", "paymentMethodId");
    const [pm] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: sale.locationId });
    if (pm?.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
    const reg = await openRegisterFor(tx, session.user.id);
    await assertAccountsMine(tx, session, [input.accountId]);
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: sale.locationId, contactId: sale.contactId, direction: "in", paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? pm?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: totals.grandTotal, paidAt: at, note: `Paid ${note.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: note.id, amount: totals.grandTotal });
  }
  await refreshPaid(tx, note.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: note.id, action: "created", changes: { debitNoteOf: sale.id, total: totals.grandTotal, reason } });
  await signNote(tx, session, note.id);
  return { id: note.id, docNo: note.docNo, total: totals.grandTotal };
}

/** The bill's notes, for its page: price-only credit notes, returns and debit notes, newest last. */
export async function notesOfBill(tx: Tx, businessId: number, saleId: number) {
  return tx.execute<{ id: number; doc_no: string | null; type: string; kind: string; grand_total: string; doc_date: string; zatca: string | null }>(sql`
    select d.id, d.doc_no, d.type,
      case when d.type = 'sale' then 'debit' when d.meta->>'priceOnly' = 'true' then 'price' else 'return' end as kind,
      d.grand_total::text, d.doc_date::text, z.status as zatca
      from documents d left join zatca_documents z on z.document_id = d.id
     where d.business_id = ${businessId} and d.parent_id = ${saleId} and d.status = 'final'
       and (d.type = 'sale_return' or (d.type = 'sale' and d.sub_type = 'debit'))
     order by d.doc_date, d.id`);
}

/** What the bill page's "Lower the price" / "Charge more" windows need: each line and what is left of it. */
export async function noteSheet(tx: Tx, businessId: number, saleId: number) {
  const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, saleId), eq(s.documents.businessId, businessId), eq(s.documents.type, "sale")));
  if (!sale || sale.status !== "final" || sale.subType === "debit") return null;
  const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, sale.id)).orderBy(s.documentLines.lineNo);
  const left = await lineValuesLeft(tx, sale, lines);
  return Promise.all(lines.map(async (l) => ({ id: l.id, lineNo: l.lineNo, name: await itemName(tx, l), total: new Decimal(l.lineTotal).toFixed(2), left: (left.get(l.id) ?? new Decimal(0)).toFixed(2), taxRate: Number(l.taxRate ?? 0) })));
}
export type NoteSheetLine = NonNullable<Awaited<ReturnType<typeof noteSheet>>>[number];
