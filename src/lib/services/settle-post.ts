import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { canPayDues, type Session } from "@/lib/auth/session";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import type { Tx } from "./stock";
import { ulid } from "ulid";
import { openRegisterFor } from "./register";
import { nextNumber } from "./numbering";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine, payingBranch } from "@/lib/auth/locations";
import { walletLocked } from "./customer-balance";
import { zatcaPhase2On } from "./zatca";
import { issueAdvanceInvoiceTx, refundAdvancesTx } from "./advance-post";
import { assertRefundCap } from "./refund-cap";
import { moneyAmount } from "@/lib/money-input";

/**
 * Settling a contact's dues — the posting itself, kept out of the "use server" action file so it is not reachable
 * from the browser (docs/05). Both the counter's "Receive payment" and a van round's collection at a stop go through
 * it, so the allocation rules exist once.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

const BILLED = (type: "sale" | "purchase") => type === "sale" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`;

/** Same, row-locked — for allocating a payment (two settlements must not both fill the same due). */
async function openDocsLocked(tx: Tx, contactId: number, type: "sale" | "purchase") {
  return tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal })
    .from(s.documents).where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), BILLED(type), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(s.documents.docDate, s.documents.id).for("update");
}

/** Settings → Business → Payments: a contact payment clears the opening balance before any invoice / bill (default on). */
export const openingFirstDefault = (settings: unknown) =>
  ((settings as Record<string, unknown> | null)?.payments as Record<string, unknown> | undefined)?.opening_first !== false;

/**
 * What is still owed on the contact's opening balance for this side: the opening amount (only when it is owed in the
 * direction we are settling — receivable from a customer, payable to a supplier) less what payments already set
 * against it (`payments.opening_amount`).
 */
export async function openingDueFor(tx: Tx, businessId: number, c: { id: number; openingBalance: string; openingBalanceType: string }, direction: "in" | "out") {
  const owed = c.openingBalanceType === (direction === "in" ? "receivable" : "payable") ? new Decimal(c.openingBalance) : new Decimal(0);
  if (owed.lte(0.005)) return new Decimal(0);
  const [r] = await tx.execute<{ paid: string }>(sql`select coalesce(sum(opening_amount), 0) as paid from payments
    where business_id = ${businessId} and contact_id = ${c.id} and direction = ${direction} and deleted_at is null and not is_refund`);
  return Decimal.max(owed.minus(r?.paid ?? 0), 0);
}

export const settleSchema = z.object({
  contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]), amount: moneyAmount("Amount must be > 0"),
  paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1),
  referenceNo: z.string().trim().nullable().default(null), note: z.string().trim().nullable().default(null),
  allocations: z.array(z.object({ documentId: z.coerce.number().int(), amount: z.coerce.number().min(0) })).nullable().default(null),
  /** Clear the opening balance first, or the open invoices / bills first; null = the business default (openingFirstDefault). */
  applyTo: z.enum(["opening", "invoices"]).nullable().default(null),
  /** Keep the whole amount as an advance (wallet) — no bill and no opening balance is touched (Money window "Advance"). */
  advanceOnly: z.boolean().default(false),
  /** docs/36 Phase B2: the VAT of the part kept as an advance (ZATCA Phase 2 — an advance tax invoice); default the standard rate */
  taxCategoryId: optInt.default(null),
});
export type SettleInput = Omit<z.infer<typeof settleSchema>, "advanceOnly" | "taxCategoryId"> & { advanceOnly?: boolean; taxCategoryId?: number | null; /** the caller makes one advance invoice for several payments (a split) */ advanceLater?: boolean };

/**
 * The posting itself, inside a caller-supplied transaction. Collecting on a van round is the same money movement as
 * receiving at the counter, so it reuses this rather than growing a second copy of the allocation rules; `stamp`
 * carries the lane / trip it happened on (modules/lanes-field-sales.md).
 */
export async function settleContactTx(tx: Tx, session: Session, input: SettleInput, stamp?: { laneId?: number | null; tripId?: number | null; /** the branch the money is taken or paid in; default the user's */ locationId?: number | null; anyBranch?: boolean }) {
  const bid = session.business!.id;
  const c = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid)) });
  if (!c) throw new AppError("Contact not found");
  if (input.direction === "out" && !canPayDues(session, "out")) throw new AppError("You need permission: payment.pay_supplier");
  if (c.kind !== "both" && (c.kind === "supplier") !== (input.direction === "out")) throw new AppError(input.direction === "in" ? "This contact is a supplier — pay them instead" : "This contact is a customer — receive from them instead");
  const branch = stamp?.locationId ?? payingBranch(session);
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }], { locationId: branch, anyBranch: stamp?.anyBranch });
  if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  const type = input.direction === "in" ? "sale" : "purchase";
  // the contact row lock keeps two settlements from both filling the same opening balance
  await tx.execute(sql`select 1 from contacts where id = ${c.id} for update`);
  const docs = await openDocsLocked(tx, c.id, type);
  let remaining = new Decimal(input.amount); const allocs: Array<{ documentId: number; amount: string }> = [];
  let opening = new Decimal(0);
  const openingDue = await openingDueFor(tx, bid, c, input.direction);
  const takeOpening = () => { const amt = Decimal.min(openingDue.minus(opening), remaining); if (amt.gt(0)) { opening = opening.plus(amt); remaining = remaining.minus(amt); } };
  const explicit = Boolean(input.allocations && input.allocations.length);
  const openingFirst = !input.advanceOnly && !explicit && (input.applyTo ? input.applyTo === "opening" : openingFirstDefault(session.business!.settings));
  if (openingFirst) takeOpening();
  if (input.advanceOnly) { /* nothing allocated: it all stays as an advance */ }
  else if (explicit) {
    for (const a of input.allocations!) { const d = docs.find((x) => x.id === a.documentId); if (!d || a.amount <= 0) continue; const due = new Decimal(d.grandTotal).minus(d.paidTotal); const amt = Decimal.min(new Decimal(a.amount), due, remaining); if (amt.lte(0)) continue; allocs.push({ documentId: d.id, amount: amt.toFixed(4) }); remaining = remaining.minus(amt); }
  } else {
    for (const d of docs) { if (remaining.lte(0)) break; const due = new Decimal(d.grandTotal).minus(d.paidTotal); const amt = Decimal.min(due, remaining); allocs.push({ documentId: d.id, amount: amt.toFixed(4) }); remaining = remaining.minus(amt); }
  }
  // invoices first (or named bills): what is left clears the opening balance before anything becomes an advance
  if (!input.advanceOnly) takeOpening();
  await assertOpenPeriod(tx, bid, atLocalDate(input.paidAt, session.business!.timeZone), { id: branch });
  await assertAccountsMine(tx, session, [input.accountId]);
  // cash taken at the counter lands in the cashier's open register, so its close expects it (not a phantom "excess")
  const reg = await openRegisterFor(tx, session.user.id);
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: branch, contactId: c.id, direction: input.direction, paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? m?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: String(input.amount), openingAmount: opening.toFixed(4), paidAt: atLocalDate(input.paidAt, session.business!.timeZone), referenceNo: input.referenceNo, note: input.note, laneId: stamp?.laneId ?? null, tripId: stamp?.tripId ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
  for (const a of allocs) { await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: a.documentId, amount: a.amount }); await refreshPaid(tx, a.documentId); }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "created", changes: { contact: c.id, direction: input.direction, amount: input.amount, openingFirst, opening: opening.toFixed(2), allocated: allocs.length, unallocated: remaining.toFixed(2) } });
  // ZATCA Phase 2: what a customer paid beyond their bills is an advance — its advance tax invoice (docs/36 B2)
  const adv = input.direction === "in" && remaining.gt(0.004) && !input.advanceLater ? await issueAdvanceInvoiceTx(tx, session, { paymentIds: [p!.id], taxCategoryId: input.taxCategoryId ?? null, what: input.note }) : null;
  return { id: p!.id, contactId: c.id, allocated: allocs.length, opening: opening.toFixed(2), unallocated: remaining.toFixed(2), advanceDocNo: adv?.docNo ?? null };
}


// ------------------------------------------------------------------ money back / money-only returns

type Side = "customer" | "supplier";
const RET_TYPE = (side: Side) => (side === "customer" ? "sale_return" : "purchase_return");
/** The direction money travels when WE receive from this side ("in" from a customer, "out" to a supplier) … */
const TOWARD_US = (side: Side) => (side === "customer" ? "in" : "out");
/** … and the opposite: giving a customer money back, or a supplier returning ours. */
const BACK = (side: Side) => (side === "customer" ? "out" : "in");

/**
 * Money we hold for the contact and could hand back: advances (payments not set against any bill or the opening balance), less earlier
 * refunds that did not go against a credit note, plus credit / debit notes not yet refunded or used.
 */
export async function heldForContact(tx: Tx, businessId: number, contactId: number, side: Side) {
  const [r] = await tx.execute<{ held: string }>(sql`select
    coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.business_id = ${businessId} and p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${TOWARD_US(side)} and not p.is_refund), 0)
    - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
      where p.business_id = ${businessId} and p.contact_id = ${contactId} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = ${BACK(side)} and p.is_refund), 0)
    + coalesce((select sum(grand_total - paid_total) from documents
      where business_id = ${businessId} and contact_id = ${contactId} and type = ${RET_TYPE(side)} and status = 'final'), 0) as held`);
  return Decimal.max(new Decimal(r?.held ?? 0), 0);
}

/** One method on the payment sheet (a split has several). */
export const payLineSchema = z.object({
  paymentMethodId: z.coerce.number().int(), accountId: optInt,
  amount: moneyAmount("Amount must be > 0"), referenceNo: z.string().trim().nullable().default(null),
});

export const refundSchema = z.object({
  contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]), amount: moneyAmount("Amount must be > 0"),
  paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1),
  referenceNo: z.string().trim().nullable().default(null), note: z.string().trim().max(200).nullable().default(null),
  /** Refund this credit / debit note first (a money-only return paid out at once). */
  documentId: optInt,
});
export type RefundInput = z.infer<typeof refundSchema>;

/**
 * Hand money back — to a customer out of their advance / credit notes, or from a supplier who returns what we paid in
 * advance. Capped at what is actually held for them, so a refund never invents a debt. Goes against open credit /
 * debit notes first (oldest first), the rest comes off the advance. Cash leaves (or enters) the cashier's open register.
 */
export async function refundContactTx(tx: Tx, session: Session, input: RefundInput, at: { /** the branch the money leaves; default the user's */ locationId?: number | null } = {}) {
  const bid = session.business!.id;
  if (input.side === "customer") assertRefundCap(session, input.amount);
  // lock the contact first (as walletContact does): two refunds at once must not both pass the "held" check below
  const [c] = await tx.select().from(s.contacts).where(and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid))).for("update");
  if (!c) throw new AppError("Contact not found");
  if (c.kind !== "both" && c.kind !== input.side) throw new AppError(`This contact is not a ${input.side}`);
  // money locked for investments is held for them but cannot be handed back (modules/investments.md)
  const held = Decimal.max((await heldForContact(tx, bid, c.id, input.side)).minus(input.side === "customer" ? await walletLocked(tx, c.id, { lock: true }) : 0), 0);
  if (new Decimal(input.amount).gt(held.plus(0.005))) {
    throw new AppError(held.lte(0.005)
      ? `Nothing is held for ${c.displayName} — there is no advance or credit to give back. Record a money-only return first if you owe them.`
      : `Only ${held.toFixed(2)} is held for ${c.displayName} (advance + open credit) — refund up to that`, "amount");
  }
  const branch = at.locationId ?? payingBranch(session);
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }], { locationId: branch });
  if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how the money was given", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  await assertOpenPeriod(tx, bid, atLocalDate(input.paidAt, session.business!.timeZone), { id: branch });
  await assertAccountsMine(tx, session, [input.accountId]);
  const [p] = await tx.insert(s.payments).values({
    businessId: bid, locationId: branch, contactId: c.id, direction: BACK(input.side), isRefund: true,
    paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? m?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null,
    amount: String(input.amount), paidAt: atLocalDate(input.paidAt, session.business!.timeZone), referenceNo: input.referenceNo, note: input.note, createdBy: session.user.id,
  }).returning({ id: s.payments.id });
  // open credit / debit notes first — the named one, then oldest first
  const notes = await tx.select({ id: s.documents.id, open: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, c.id), eq(s.documents.type, RET_TYPE(input.side)), eq(s.documents.status, "final"), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`))
    .orderBy(sql`${s.documents.id} = ${input.documentId ?? -1} desc`, s.documents.docDate, s.documents.id).for("update");
  let left = new Decimal(input.amount);
  for (const n of notes) {
    if (left.lte(0.005)) break;
    const amt = Decimal.min(new Decimal(n.open), left);
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: n.id, amount: amt.toFixed(4) });
    await refreshPaid(tx, n.id);
    left = left.minus(amt);
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "refunded", changes: { contact: c.id, side: input.side, amount: input.amount, fromAdvance: left.toFixed(2), note: input.note } });
  // ZATCA Phase 2: advance money given back — a credit note against its advance invoice(s) (docs/36 B2)
  if (input.side === "customer" && left.gt(0.004)) await refundAdvancesTx(tx, session, c.id, left, input.note);
  return { id: p!.id, contactId: c.id, amount: new Decimal(input.amount).toFixed(2), fromAdvance: left.toFixed(2) };
}

export const moneyReturnSchema = z.object({
  contactId: z.coerce.number().int(), side: z.enum(["customer", "supplier"]), amount: moneyAmount("Amount must be > 0"),
  docDate: z.string().min(1), note: z.string().trim().min(1, "Say what it is for").max(300),
  /** Hand the money over straight away (otherwise it stays as their credit, set against the next bill / refunded later).
   *  One line per method from the payment sheet; less than the full amount is fine — the rest stays as their credit. */
  payNow: z.array(payLineSchema).min(1, "Enter an amount").nullable().default(null),
});
export type MoneyReturnInput = z.infer<typeof moneyReturnSchema>;

/**
 * A return in money only — no items, no stock: a rate difference, a short / damaged delivery not taken back, a goodwill
 * amount. For a customer it is a credit note (sale_return), for a supplier a debit note (purchase_return); either way
 * it lowers the balance on the statement. Optionally paid out at once.
 */
export async function moneyReturnTx(tx: Tx, session: Session, input: MoneyReturnInput, branch: { locationId?: number | null } = {}) {
  const bid = session.business!.id;
  const c = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid)) });
  if (!c) throw new AppError("Contact not found");
  if (c.isDefault) throw new AppError("A walk-in customer has no account — refund at the counter instead");
  if (c.kind !== "both" && c.kind !== input.side) throw new AppError(`This contact is not a ${input.side}`);
  const type = RET_TYPE(input.side);
  // ZATCA Phase 2: a credit note is a tax document — it names the bill and carries VAT (docs/36 Phase B)
  if (type === "sale_return" && zatcaPhase2On(session.business)) throw new AppError("With ZATCA e-invoicing on, a credit note must name the bill: open the bill and use \"Lower the price\"");
  const locationId = session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  const at = atLocalDate(input.docDate, session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at);
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId, docType: type, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const amt = new Decimal(input.amount).toDecimalPlaces(2).toFixed(4);
  const [d] = await tx.insert(s.documents).values({
    publicId: ulid(), businessId: bid, type, status: "final", docNo, locationId, contactId: c.id, docDate: at, finalisedAt: at, notes: input.note,
    subtotal: amt, grandTotal: amt, createdBy: session.user.id, meta: { moneyOnly: true },
  }).returning({ id: s.documents.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: type, entityId: d!.id, action: "created", changes: { moneyOnly: true, contact: c.id, amount: input.amount, note: input.note } });
  let refunded = "0.00";
  if (input.payNow) {
    const paying = input.payNow.reduce((a, l) => a.plus(l.amount), new Decimal(0));
    if (paying.gt(new Decimal(amt).plus(0.005))) throw new AppError(`The payments add up to more than the ${new Decimal(amt).toFixed(2)} on this note`, "amount");
    for (const l of input.payNow) await refundContactTx(tx, session, { contactId: c.id, side: input.side, ...l, paidAt: at.toISOString(), note: input.note, documentId: d!.id }, { locationId: branch.locationId ?? locationId });
    refunded = paying.toFixed(2);
  }
  return { id: d!.id, docNo, contactId: c.id, refunded };
}
