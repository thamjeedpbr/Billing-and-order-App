import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, canPayDues, type Session } from "@/lib/auth/session";
import { nextUniqueNumber } from "./numbering";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { refundContactTx, settleContactTx } from "./settle-post";
import { createExpenseTx, docDateOf } from "./expense-post";
import type { Tx } from "./stock";
import { assertOpenPeriod, assertRegistersOpen } from "./period-lock";
import { refundVoidedAdvancesTx } from "./advance-post";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine, inMyLocations } from "@/lib/auth/locations";
import { openRegisterFor } from "./register";
import { moneyAmount } from "@/lib/money-input";
import { splitField } from "@/lib/payments/split";

/**
 * Money window (modules/payments.md §Money window) — one receipt (RV) or payment (PV) voucher holds many rows; each row
 * posts through the same code the single-purpose screens use (settle / refund / expense / transfer), all in ONE
 * transaction: a bad row rolls the whole voucher back and the error points at that row.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

export const PARTY_KINDS = ["contact", "expense", "staff", "account", "ledger"] as const;
export const ROW_MODES = ["dues", "advance", "opening", "refund", "expense", "salary", "staff_advance", "staff_other", "transfer", "ledger"] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];
export type RowMode = (typeof ROW_MODES)[number];

export const voucherRowSchema = z.object({
  partyKind: z.enum(PARTY_KINDS), partyId: z.coerce.number().int().positive("Pick who"),
  mode: z.enum(ROW_MODES),
  amount: moneyAmount("Amount must be > 0", "Enter the amount"),
  paymentMethodId: z.coerce.number({ message: "Pick how" }).int(), accountId: optInt,
  referenceNo: z.string().trim().nullable().default(null), narration: z.string().trim().max(300).nullable().default(null),
  /** Expense rows only (optional, as on the expense form): who it was paid to (any contact) / which staff member it was for. */
  payeeContactId: optInt.optional(), forUserId: optInt.optional(),
  /** Expense and salary rows: Multi-pay — one expense paid with several methods, adding up to `amount`. */
  split: splitField.optional(),
});
export const voucherSchema = z.object({
  direction: z.enum(["in", "out"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  note: z.string().trim().max(300).nullable().default(null),
  rows: z.array(voucherRowSchema).min(1, "Add at least one row"),
  /** one per form (review M2): a double submit or a retry after a lost answer gets the first voucher back */
  clientKey: z.string().trim().max(64).nullable().optional(),
});
export type VoucherInput = z.infer<typeof voucherSchema>;
export type VoucherRow = z.infer<typeof voucherRowSchema>;

/**
 * Staff (modules/accounting.md §Staff): every staff member is a ledger (`staff:<userId>`).
 *   salary / staff_other  an expense for the staff member, paid now: Dr expense head, Cr staff · Dr staff, Cr cash → nets to 0
 *                         (category: the first existing of these names — the seeded "Salaries & wages" is reused — else created)
 *   staff_advance         money against their balance: Pay = salary due paid / advance given (Dr staff, Cr cash);
 *                         Receive = advance returned (Dr cash, Cr staff). Salary due is posted by journal: Dr Salaries, Cr staff.
 */
export const STAFF_CATEGORY: Record<"salary" | "staff_other", string[]> = {
  salary: ["Salaries & wages", "Salary", "Salaries"], staff_other: ["Staff expense", "Staff welfare"],
};

/** Which modes a party kind allows on each tab — the grid offers exactly these. */
export function modesFor(kind: PartyKind, direction: "in" | "out", contactKind?: string | null): RowMode[] {
  if (kind === "expense") return direction === "out" ? ["expense"] : [];
  if (kind === "staff") return direction === "out" ? ["staff_advance", "salary", "staff_other"] : ["staff_advance"];
  if (kind === "account") return ["transfer"];
  if (kind === "ledger") return ["ledger"];
  // contact: the side we trade with on this tab settles dues; the other side gets money back
  const settles = direction === "in" ? contactKind !== "supplier" : contactKind !== "customer";
  const refunds = direction === "in" ? contactKind !== "customer" : contactKind !== "supplier";
  return [...(settles ? (["dues", "advance", "opening"] as RowMode[]) : []), ...(refunds ? (["refund"] as RowMode[]) : [])];
}

/** A contact's modes on this tab, less what this user may not post: settling needs canPayDues (suppliers: pay_supplier too), money back needs payment.refund. */
export function contactModes(session: Session, direction: "in" | "out", contactKind: string | null): RowMode[] {
  const settle = canPayDues(session, direction), refund = can(session, "payment.refund");
  return modesFor("contact", direction, contactKind).filter((m) => (m === "refund" ? refund : settle));
}

const need = (session: Session, key: string) => { if (!can(session, key)) throw new AppError(`You need permission: ${key}`); };

async function expenseCategoryByName(tx: Tx, businessId: number, names: string[]) {
  const found = await tx.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
    .where(and(eq(s.expenseCategories.businessId, businessId), isNull(s.expenseCategories.deletedAt), sql`lower(${s.expenseCategories.name}) in (${sql.join(names.map((n) => sql`${n.toLowerCase()}`), sql`, `)})`));
  for (const n of names) { const hit = found.find((f) => f.name.toLowerCase() === n.toLowerCase()); if (hit) return hit.id; }
  const [c] = await tx.insert(s.expenseCategories).values({ businessId, name: names[0]! }).returning({ id: s.expenseCategories.id });
  return c!.id;
}

/** Cash ↔ bank (or any two accounts): two payments, out of `from` and into `to`, no contact, linked by transfer_id. */
export async function transferFundsTx(tx: Tx, session: Session, p: { fromAccountId: number; toAccountId: number; amount: number; paymentMethodId: number; at: Date; locationId: number | null; referenceNo: string | null; note: string | null }) {
  const bid = session.business!.id;
  if (p.fromAccountId === p.toAccountId) throw new AppError("Pick two different accounts");
  await assertAccountsMine(tx, session, [p.fromAccountId, p.toAccountId]);
  const accs = await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name }).from(s.paymentAccounts)
    .where(and(eq(s.paymentAccounts.businessId, bid), inArray(s.paymentAccounts.id, [p.fromAccountId, p.toAccountId]), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)));
  const from = accs.find((a) => a.id === p.fromAccountId), to = accs.find((a) => a.id === p.toAccountId);
  if (!from || !to) throw new AppError("Pick an open account");
  await paymentMethodsFor(tx, bid, [{ paymentMethodId: p.paymentMethodId, accountId: null, amount: p.amount, referenceNo: null, tendered: null }], { locationId: null, looseAccount: true }); // both accounts are named
  const transferId = ulid();
  const base = { businessId: bid, locationId: p.locationId, contactId: null, paymentMethodId: p.paymentMethodId, amount: String(p.amount), paidAt: p.at, referenceNo: p.referenceNo, transferId, createdBy: session.user.id };
  const [o] = await tx.insert(s.payments).values({ ...base, direction: "out", accountId: from.id, note: p.note ?? `Transfer to ${to.name}` }).returning({ id: s.payments.id });
  const [i] = await tx.insert(s.payments).values({ ...base, direction: "in", accountId: to.id, note: p.note ?? `Transfer from ${from.name}` }).returning({ id: s.payments.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: o!.id, action: "transfer", changes: { from: from.id, to: to.id, amount: p.amount, transferId } });
  return [o!.id, i!.id];
}

/** Post one row; returns the payment ids it created. */
async function postRow(tx: Tx, session: Session, v: { id: number; direction: "in" | "out"; at: Date; locationId: number }, r: VoucherRow) {
  const bid = session.business!.id;
  const paidAt = v.at.toISOString();
  await assertAccountsMine(tx, session, [r.accountId]);
  if (r.partyKind === "contact") {
    const [c] = await tx.select({ kind: s.contacts.kind }).from(s.contacts).where(and(eq(s.contacts.id, r.partyId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
    if (!c) throw new AppError("Contact not found");
    if (!modesFor("contact", v.direction, c.kind).includes(r.mode)) throw new AppError(`Can't ${r.mode === "refund" ? "refund" : "settle"} this contact on the ${v.direction === "in" ? "Receive" : "Pay"} tab`);
    if (r.mode === "refund") {
      need(session, "payment.refund");
      const res = await refundContactTx(tx, session, { contactId: r.partyId, side: v.direction === "in" ? "supplier" : "customer", amount: r.amount, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paidAt, referenceNo: r.referenceNo, note: r.narration, documentId: null }, { locationId: v.locationId });
      return [res.id];
    }
    need(session, "payment.pay_contact_due");
    const res = await settleContactTx(tx, session, { contactId: r.partyId, direction: v.direction, amount: r.amount, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paidAt, referenceNo: r.referenceNo, note: r.narration, allocations: null, applyTo: r.mode === "opening" ? "opening" : null, advanceOnly: r.mode === "advance" }, { locationId: v.locationId });
    return [res.id];
  }
  if (r.partyKind === "staff" && r.mode === "staff_advance") {
    const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, r.partyId), eq(s.users.businessId, bid)));
    if (!u) throw new AppError("Staff member not found");
    need(session, "payment.create");
    const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: r.amount, referenceNo: null, tendered: null }], { locationId: v.locationId });
    if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: v.locationId, contactId: null, ledgerKey: `staff:${u.id}`, direction: v.direction, paymentMethodId: r.paymentMethodId, accountId: r.accountId ?? m?.defaultAccountId ?? null, amount: String(r.amount), paidAt: v.at, referenceNo: r.referenceNo, note: r.narration, createdBy: session.user.id }).returning({ id: s.payments.id });
    // paid out: settles their unpaid salary / staff expenses first (the Expenses list shows them paid); the rest is an advance
    if (v.direction === "out") await allocateStaffPayment(tx, bid, u.id, p!.id, r.amount);
    return [p!.id];
  }
  if (r.partyKind === "expense" || r.partyKind === "staff") {
    if (v.direction !== "out") throw new AppError("Expenses and salary go on the Pay tab");
    need(session, "expense.create");
    let categoryId = r.partyId, forUser: number | null = r.partyKind === "expense" ? r.forUserId ?? null : null;
    if (r.partyKind === "staff") {
      if (!(r.mode in STAFF_CATEGORY)) throw new AppError("Pick salary, advance or other");
      forUser = r.partyId;
      categoryId = await expenseCategoryByName(tx, bid, STAFF_CATEGORY[r.mode as keyof typeof STAFF_CATEGORY]);
    }
    const res = await createExpenseTx(tx, session, {
      expenseCategoryId: categoryId, locationId: v.locationId, docDate: paidAt, amount: r.amount, taxAmount: 0, contactId: r.partyKind === "expense" ? r.payeeContactId ?? null : null, expenseForUserId: forUser,
      referenceNo: null, notes: r.narration, payNow: true, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paymentRef: r.referenceNo, split: r.split, meta: { voucherId: v.id },
    });
    return res.paymentIds;
  }
  if (r.partyKind === "ledger") {
    // capital brought in, drawings, a loan taken / repaid, other income…: money against a chart ledger (no contact)
    const [l] = await tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.id, r.partyId), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt)));
    if (!l) throw new AppError("Ledger not found");
    const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: r.amount, referenceNo: null, tendered: null }], { locationId: v.locationId });
    if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: v.locationId, contactId: null, ledgerKey: `ledger:${l.id}`, direction: v.direction, paymentMethodId: r.paymentMethodId, accountId: r.accountId ?? m?.defaultAccountId ?? null, amount: String(r.amount), paidAt: v.at, referenceNo: r.referenceNo, note: r.narration, createdBy: session.user.id }).returning({ id: s.payments.id });
    return [p!.id];
  }
  // account ↔ account: Pay = from the "paid via" account to the party account; Receive = the other way round
  need(session, "account.transfer");
  // an account named for a transfer is only checked to be the user's own (transferFundsTx): branches may send money to each other
  const [m] = r.accountId != null ? [] : await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: null, amount: r.amount, referenceNo: null, tendered: null }], { locationId: v.locationId });
  const via = r.accountId ?? m?.defaultAccountId ?? null;
  if (!via) throw new AppError("Pick the account the money moves through", "accountId");
  return transferFundsTx(tx, session, {
    fromAccountId: v.direction === "out" ? via : r.partyId, toAccountId: v.direction === "out" ? r.partyId : via,
    amount: r.amount, paymentMethodId: r.paymentMethodId, at: v.at, locationId: v.locationId, referenceNo: r.referenceNo, note: r.narration,
  });
}

/**
 * Give payments taken outside the Money window (Receive dues / Pay supplier on a contact) a receipt (RV) or payment
 * (PV) number: one voucher over them, numbered from the same series, so they print and list like any voucher and can be
 * cancelled from the Money window. The payments must already be inserted, all in one direction.
 */
export async function stampVoucherTx(tx: Tx, session: Session, input: { direction: "in" | "out"; paymentIds: number[]; note: string | null }) {
  if (!input.paymentIds.length) return null;
  const bid = session.business!.id;
  const pays = await tx.select({ amount: s.payments.amount, paidAt: s.payments.paidAt, locationId: s.payments.locationId }).from(s.payments).where(and(eq(s.payments.businessId, bid), inArray(s.payments.id, input.paymentIds)));
  const total = pays.reduce((a, p) => a.plus(p.amount), new Decimal(0));
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: input.direction === "in" ? "receipt_voucher" : "payment_voucher", at: pays[0]?.paidAt ?? undefined, timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 },
    async (n) => (await tx.select({ id: s.moneyVouchers.id }).from(s.moneyVouchers).where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.docNo, n))).limit(1)).length > 0);
  const [v] = await tx.insert(s.moneyVouchers).values({ businessId: bid, locationId: pays[0]?.locationId ?? null, direction: input.direction, docNo, voucherDate: pays[0]?.paidAt ?? new Date(), total: total.toFixed(4), note: input.note, createdBy: session.user.id }).returning({ id: s.moneyVouchers.id });
  await tx.update(s.payments).set({ voucherId: v!.id }).where(inArray(s.payments.id, input.paymentIds));
  return { id: v!.id, docNo };
}

export async function postMoneyVoucherTx(tx: Tx, session: Session, input: VoucherInput) {
  const bid = session.business!.id;
  // the same form sent twice: attempts are serialised on the key and the second gets the first voucher (review M2)
  if (input.clientKey) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${bid}:voucher:${input.clientKey}`}, 0))`);
    const [dup] = await tx.select({ id: s.moneyVouchers.id, docNo: s.moneyVouchers.docNo, total: s.moneyVouchers.total }).from(s.moneyVouchers)
      .where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.clientKey, input.clientKey)));
    if (dup) {
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.payments).where(eq(s.payments.voucherId, dup.id));
      return { id: dup.id, docNo: dup.docNo, total: new Decimal(dup.total).toFixed(2), payments: n?.n ?? 0 };
    }
  }
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  const at = docDateOf(input.date, new Date(), session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at, { id: input.locationId });
  const total = input.rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toDecimalPlaces(2);
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: input.direction === "in" ? "receipt_voucher" : "payment_voucher", at, timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 },
    async (n) => (await tx.select({ id: s.moneyVouchers.id }).from(s.moneyVouchers).where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.docNo, n))).limit(1)).length > 0);
  const [v] = await tx.insert(s.moneyVouchers).values({ businessId: bid, locationId: input.locationId, direction: input.direction, docNo, voucherDate: at, total: total.toFixed(4), note: input.note, clientKey: input.clientKey || null, createdBy: session.user.id }).returning({ id: s.moneyVouchers.id });
  const ids: number[] = [];
  for (const [i, r] of input.rows.entries()) {
    try { ids.push(...(await postRow(tx, session, { id: v!.id, direction: input.direction, at, locationId: input.locationId }, r))); }
    catch (e) { if (e instanceof AppError) throw new AppError(`Row ${i + 1}: ${e.message}`, `rows.${i}`); throw e; }
  }
  if (ids.length) await tx.update(s.payments).set({ voucherId: v!.id, locationId: input.locationId }).where(inArray(s.payments.id, ids));
  // Cash that passes the cashier's drawer belongs to their open register, or its close books it a second time as short /
  // excess. Staff and ledger rows are stamped here (contact rows, refunds and expenses stamp themselves). Transfers are
  // left off: both legs carry one method, so on the register they would cancel out.
  const reg = ids.length ? await openRegisterFor(tx, session.user.id) : null;
  if (reg) await tx.update(s.payments).set({ cashRegisterId: reg.id }).where(and(inArray(s.payments.id, ids), isNull(s.payments.cashRegisterId), isNull(s.payments.transferId)));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: v!.id, action: "created", changes: { docNo, direction: input.direction, rows: input.rows.length, total: total.toFixed(2) } });
  return { id: v!.id, docNo, total: total.toFixed(2), payments: ids.length };
}

/**
 * Cancel a whole voucher: every payment on it is removed (soft delete) and the bills it paid reopen; expenses that the
 * voucher itself created are cancelled with it. Earlier expenses / bills are never touched beyond their allocation.
 */
export async function cancelMoneyVoucherTx(tx: Tx, session: Session, id: number, reason: string | null = null) {
  const bid = session.business!.id;
  const [v] = await tx.select().from(s.moneyVouchers).where(and(eq(s.moneyVouchers.id, id), eq(s.moneyVouchers.businessId, bid))).for("update");
  if (!v) throw new AppError("Voucher not found");
  if (v.cancelledAt) throw new AppError("This voucher is already cancelled");
  // money another branch confirmed also leaves that branch's account
  if (v.reason === "branch" && v.confirmedAt && !inMyLocations(session, v.toLocationId)) throw new AppError("The other branch already has this money. Ask someone who works in both branches to cancel it.");
  await assertOpenPeriod(tx, bid, v.voucherDate, { id: v.locationId, existing: true });
  if (v.confirmedAt) await assertOpenPeriod(tx, bid, v.confirmedAt, { id: v.toLocationId, existing: true });
  const pays = await tx.select({ id: s.payments.id }).from(s.payments).where(and(eq(s.payments.voucherId, id), isNull(s.payments.deletedAt)));
  const pids = pays.map((p) => p.id);
  if (pids.length) {
    await assertRegistersOpen(tx, bid, pids); // a closed register's count stays as it was made
    // an advance from this voucher that a later invoice already used (customer wallet, documents.meta.walletPaid) would
    // silently reopen that invoice — it has to be reversed there first
    const used = await tx.execute<{ doc_no: string | null; id: number }>(sql`select distinct d.doc_no, d.id from payment_allocations pa join documents d on d.id = pa.document_id
      where pa.payment_id in (${sql.join(pids.map((x) => sql`${x}`), sql`, `)})
        and exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = pa.payment_id)`);
    if (used.length) throw new AppError(`An advance on ${v.docNo} was already used on ${used.map((u) => u.doc_no ?? `#${u.id}`).join(", ")} — take it off that bill first`);
    // A bill / expense this voucher paid was cancelled and the money already handed back by a mirror refund
    // (payment-reverse.ts). Deleting the original now would leave that refund standing on its own: money out that never
    // came in. The voucher and its refund both stand — nothing is left to cancel.
    const refunded = await tx.execute<{ doc_no: string | null; id: number | null }>(sql`select distinct d.doc_no, d.id from payments r
      left join payment_allocations pa on pa.payment_id = r.id left join documents d on d.id = pa.document_id
      where r.refund_of_payment_id in (${sql.join(pids.map((x) => sql`${x}`), sql`, `)}) and r.deleted_at is null`);
    if (refunded.length) throw new AppError(`Money on ${v.docNo} was already refunded when ${refunded.map((u) => u.doc_no ?? (u.id ? `#${u.id}` : "a bill")).join(", ")} was cancelled — the voucher can't be cancelled again`);
    const allocs = await tx.select({ documentId: s.paymentAllocations.documentId, type: s.documents.type, meta: s.documents.meta }).from(s.paymentAllocations)
      .innerJoin(s.documents, eq(s.documents.id, s.paymentAllocations.documentId)).where(inArray(s.paymentAllocations.paymentId, pids));
    await tx.delete(s.paymentAllocations).where(inArray(s.paymentAllocations.paymentId, pids));
    await refundVoidedAdvancesTx(tx, session, pids, `Voucher ${v.docNo ?? id} cancelled`);
    await tx.update(s.payments).set({ deletedAt: new Date(), updatedAt: new Date() }).where(inArray(s.payments.id, pids));
    for (const a of allocs) {
      const own = a.type === "expense" && (a.meta as Record<string, unknown> | null)?.voucherId === id;
      if (own) await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: `Voucher ${v.docNo} cancelled` }).where(eq(s.documents.id, a.documentId));
      await refreshPaid(tx, a.documentId);
    }
  }
  await tx.update(s.moneyVouchers).set({ cancelledAt: new Date(), cancelledBy: session.user.id, cancelReason: reason, updatedAt: new Date() }).where(eq(s.moneyVouchers.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: id, action: "cancelled", changes: { docNo: v.docNo, payments: pids.length, reason } });
  return { id, docNo: v.docNo };
}

// ------------------------------------------------------------------ staff: salary sheet, advances (modules/accounting.md §Staff ledgers)

/** Open (unpaid) expenses for a staff member — salary due first in date order. */
async function openStaffExpenses(tx: Tx, businessId: number, userId: number) {
  return tx.select({ id: s.documents.id, due: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` }).from(s.documents)
    .where(and(eq(s.documents.businessId, businessId), eq(s.documents.type, "expense"), eq(s.documents.status, "final"), eq(s.documents.expenseForUserId, userId), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`))
    .orderBy(s.documents.docDate, s.documents.id).for("update");
}

/** Money paid to a staff member settles their oldest unpaid salary / staff expenses; what is left stays an advance. */
export async function allocateStaffPayment(tx: Tx, businessId: number, userId: number, paymentId: number, amount: Decimal.Value) {
  let left = new Decimal(amount);
  for (const d of await openStaffExpenses(tx, businessId, userId)) {
    if (left.lte(0.005)) break;
    const take = Decimal.min(left, new Decimal(d.due));
    await tx.insert(s.paymentAllocations).values({ paymentId, documentId: d.id, amount: take.toFixed(4) });
    await refreshPaid(tx, d.id);
    left = left.minus(take);
  }
}

/**
 * An advance a staff member already took (staff-ledger money paid out and not yet set against an expense, less what they
 * returned) is set against a new salary / staff expense of theirs.
 */
export async function applyStaffAdvance(tx: Tx, businessId: number, userId: number, documentId: number, cap?: Decimal.Value | null) {
  const key = `staff:${userId}`;
  const pays = await tx.execute<{ id: number; free: string }>(sql`
    select p.id, p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0) as free
      from payments p where p.business_id = ${businessId} and p.ledger_key = ${key} and p.direction = 'out' and p.deleted_at is null
     order by p.paid_at, p.id for update`);
  const [ret] = await tx.execute<{ v: string }>(sql`select coalesce(sum(amount), 0) as v from payments where business_id = ${businessId} and ledger_key = ${key} and direction = 'in' and deleted_at is null`);
  let avail = pays.reduce((a, p) => a.plus(Decimal.max(new Decimal(p.free), 0)), new Decimal(0)).minus(ret?.v ?? 0);
  const [doc] = await tx.select({ due: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` }).from(s.documents).where(eq(s.documents.id, documentId));
  let due = new Decimal(doc?.due ?? 0);
  if (cap != null) due = Decimal.min(due, new Decimal(cap)); // a payroll run sets off at most what its row says (docs/32 §7.2)
  for (const p of pays) {
    if (avail.lte(0.005) || due.lte(0.005)) break;
    const take = Decimal.min(new Decimal(p.free), avail, due);
    if (take.lte(0.005)) continue;
    await tx.insert(s.paymentAllocations).values({ paymentId: Number(p.id), documentId, amount: take.toFixed(4) });
    avail = avail.minus(take); due = due.minus(take);
  }
  await refreshPaid(tx, documentId);
}

/** What a staff member still owes from advances: money paid out on their ledger not yet set against an expense, less what they returned. */
export async function staffAdvanceOpen(tx: Tx, businessId: number, userId: number) {
  const key = `staff:${userId}`;
  const [r] = await tx.execute<{ v: string }>(sql`
    select coalesce((select sum(greatest(p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0), 0))
                       from payments p where p.business_id = ${businessId} and p.ledger_key = ${key} and p.direction = 'out' and p.deleted_at is null), 0)
         - coalesce((select sum(amount) from payments where business_id = ${businessId} and ledger_key = ${key} and direction = 'in' and deleted_at is null), 0) as v`);
  return Decimal.max(new Decimal(r?.v ?? 0), 0);
}

export const salaryPostSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Pick a month"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  headId: z.coerce.number({ message: "Pick the salary expense head" }).int(),
  label: z.string().trim().min(1).max(40),
  rows: z.array(z.object({ userId: z.coerce.number().int(), amount: moneyAmount("Amount must be > 0") })).min(1, "Enter at least one salary"),
});

/**
 * Post salaries: one unpaid expense per staff member (salary head, "for" that person, meta.salaryMonth) — Dr salary,
 * Cr their staff ledger — then any advance they took is set against it. A month is posted once per person.
 */
export async function postSalariesTx(tx: Tx, session: Session, input: z.infer<typeof salaryPostSchema>) {
  const bid = session.business!.id;
  const [loc] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)))
    .orderBy(sql`${s.locations.id} = ${session.user.defaultLocationId ?? 0} desc`, s.locations.id).limit(1);
  if (!loc) throw new AppError("Add a location first");
  const done = await tx.execute<{ uid: number; name: string }>(sql`select d.expense_for_user_id as uid, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name
      from documents d join users u on u.id = d.expense_for_user_id
     where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.meta->>'salaryMonth' = ${input.month}
       and d.expense_for_user_id in (${sql.join(input.rows.map((r) => sql`${r.userId}`), sql`, `)})`);
  if (done.length) throw new AppError(`Salary for ${input.label} is already posted for ${done.map((d) => d.name).join(", ")}`);
  const inRun = await tx.execute<{ name: string; run_no: string }>(sql`select trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, r.run_no
      from payroll_lines l join payroll_runs r on r.id = l.run_id join users u on u.id = l.user_id
     where l.business_id = ${bid} and l.cancelled_at is null and r.period_from <= (${`${input.month}-01`}::date + interval '1 month' - interval '1 day')::date and r.period_to >= ${`${input.month}-01`}::date
       and l.user_id in (${sql.join(input.rows.map((r) => sql`${r.userId}`), sql`, `)})`);
  if (inRun.length) throw new AppError(`Some of ${input.label} is already in payroll for ${[...new Set(inRun.map((d) => `${d.name} (${d.run_no})`))].join(", ")}`);
  const out: Array<{ docNo: string; userId: number }> = [];
  let total = new Decimal(0);
  for (const r of input.rows) {
    const res = await createExpenseTx(tx, session, {
      expenseCategoryId: input.headId, locationId: (session.user.defaultLocationId && (can(session, "location.access_all") || session.locationIds.includes(session.user.defaultLocationId))) ? session.user.defaultLocationId : loc.id,
      docDate: input.date, amount: r.amount, taxAmount: 0, contactId: null, expenseForUserId: r.userId, referenceNo: null, notes: `Salary for ${input.label}`,
      payNow: false, paymentMethodId: null, accountId: null, paymentRef: null, meta: { salaryMonth: input.month },
    });
    await applyStaffAdvance(tx, bid, r.userId, res.id);
    out.push({ docNo: res.docNo, userId: r.userId }); total = total.plus(r.amount);
  }
  return { count: out.length, total: total.toFixed(2), docs: out };
}
