import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { nextUniqueNumber } from "./numbering";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { refundContactTx, settleContactTx } from "./settle-post";
import { createExpenseTx, docDateOf } from "./expense-post";
import type { Tx } from "./stock";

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
  amount: z.coerce.number({ message: "Enter the amount" }).positive("Amount must be > 0"),
  paymentMethodId: z.coerce.number({ message: "Pick how" }).int(), accountId: optInt,
  referenceNo: z.string().trim().nullable().default(null), narration: z.string().trim().max(300).nullable().default(null),
});
export const voucherSchema = z.object({
  direction: z.enum(["in", "out"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  note: z.string().trim().max(300).nullable().default(null),
  rows: z.array(voucherRowSchema).min(1, "Add at least one row"),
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
  const accs = await tx.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name }).from(s.paymentAccounts)
    .where(and(eq(s.paymentAccounts.businessId, bid), inArray(s.paymentAccounts.id, [p.fromAccountId, p.toAccountId]), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)));
  const from = accs.find((a) => a.id === p.fromAccountId), to = accs.find((a) => a.id === p.toAccountId);
  if (!from || !to) throw new AppError("Pick an open account");
  await paymentMethodsFor(tx, bid, [{ paymentMethodId: p.paymentMethodId, accountId: null, amount: p.amount, referenceNo: null, tendered: null }]);
  const transferId = ulid();
  const base = { businessId: bid, locationId: p.locationId, contactId: null, paymentMethodId: p.paymentMethodId, amount: String(p.amount), paidAt: p.at, referenceNo: p.referenceNo, transferId, createdBy: session.user.id };
  const [o] = await tx.insert(s.payments).values({ ...base, direction: "out", accountId: from.id, note: p.note ?? `Transfer to ${to.name}` }).returning({ id: s.payments.id });
  const [i] = await tx.insert(s.payments).values({ ...base, direction: "in", accountId: to.id, note: p.note ?? `Transfer from ${from.name}` }).returning({ id: s.payments.id });
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: o!.id, action: "transfer", changes: { from: from.id, to: to.id, amount: p.amount, transferId } });
  return [o!.id, i!.id];
}

/** Post one row; returns the payment ids it created. */
async function postRow(tx: Tx, session: Session, v: { id: number; direction: "in" | "out"; at: Date; locationId: number }, r: VoucherRow) {
  const bid = session.business!.id;
  const paidAt = v.at.toISOString();
  if (r.partyKind === "contact") {
    const [c] = await tx.select({ kind: s.contacts.kind }).from(s.contacts).where(and(eq(s.contacts.id, r.partyId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
    if (!c) throw new AppError("Contact not found");
    if (!modesFor("contact", v.direction, c.kind).includes(r.mode)) throw new AppError(`Can't ${r.mode === "refund" ? "refund" : "settle"} this contact on the ${v.direction === "in" ? "Receive" : "Pay"} tab`);
    if (r.mode === "refund") {
      need(session, "payment.refund");
      const res = await refundContactTx(tx, session, { contactId: r.partyId, side: v.direction === "in" ? "supplier" : "customer", amount: r.amount, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paidAt, referenceNo: r.referenceNo, note: r.narration, documentId: null });
      return [res.id];
    }
    need(session, "payment.pay_contact_due");
    const res = await settleContactTx(tx, session, { contactId: r.partyId, direction: v.direction, amount: r.amount, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paidAt, referenceNo: r.referenceNo, note: r.narration, allocations: null, applyTo: r.mode === "opening" ? "opening" : null, advanceOnly: r.mode === "advance" });
    return [res.id];
  }
  if (r.partyKind === "staff" && r.mode === "staff_advance") {
    const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, r.partyId), eq(s.users.businessId, bid)));
    if (!u) throw new AppError("Staff member not found");
    need(session, "payment.create");
    const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: r.amount, referenceNo: null, tendered: null }]);
    if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: v.locationId, contactId: null, ledgerKey: `staff:${u.id}`, direction: v.direction, paymentMethodId: r.paymentMethodId, accountId: r.accountId ?? m?.defaultAccountId ?? null, amount: String(r.amount), paidAt: v.at, referenceNo: r.referenceNo, note: r.narration, createdBy: session.user.id }).returning({ id: s.payments.id });
    return [p!.id];
  }
  if (r.partyKind === "expense" || r.partyKind === "staff") {
    if (v.direction !== "out") throw new AppError("Expenses and salary go on the Pay tab");
    need(session, "expense.create");
    let categoryId = r.partyId, forUser: number | null = null;
    if (r.partyKind === "staff") {
      if (!(r.mode in STAFF_CATEGORY)) throw new AppError("Pick salary, advance or other");
      forUser = r.partyId;
      categoryId = await expenseCategoryByName(tx, bid, STAFF_CATEGORY[r.mode as keyof typeof STAFF_CATEGORY]);
    }
    const res = await createExpenseTx(tx, session, {
      expenseCategoryId: categoryId, locationId: v.locationId, docDate: paidAt, amount: r.amount, taxAmount: 0, contactId: null, expenseForUserId: forUser,
      referenceNo: null, notes: r.narration, payNow: true, paymentMethodId: r.paymentMethodId, accountId: r.accountId, paymentRef: r.referenceNo, meta: { voucherId: v.id },
    });
    return res.paymentId ? [res.paymentId] : [];
  }
  if (r.partyKind === "ledger") {
    // capital brought in, drawings, a loan taken / repaid, other income…: money against a chart ledger (no contact)
    const [l] = await tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.id, r.partyId), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt)));
    if (!l) throw new AppError("Ledger not found");
    const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: r.amount, referenceNo: null, tendered: null }]);
    if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: v.locationId, contactId: null, ledgerKey: `ledger:${l.id}`, direction: v.direction, paymentMethodId: r.paymentMethodId, accountId: r.accountId ?? m?.defaultAccountId ?? null, amount: String(r.amount), paidAt: v.at, referenceNo: r.referenceNo, note: r.narration, createdBy: session.user.id }).returning({ id: s.payments.id });
    return [p!.id];
  }
  // account ↔ account: Pay = from the "paid via" account to the party account; Receive = the other way round
  need(session, "account.transfer");
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: r.amount, referenceNo: null, tendered: null }]);
  const via = r.accountId ?? m?.defaultAccountId ?? null;
  if (!via) throw new AppError("Pick the account the money moves through", "accountId");
  return transferFundsTx(tx, session, {
    fromAccountId: v.direction === "out" ? via : r.partyId, toAccountId: v.direction === "out" ? r.partyId : via,
    amount: r.amount, paymentMethodId: r.paymentMethodId, at: v.at, locationId: v.locationId, referenceNo: r.referenceNo, note: r.narration,
  });
}

export async function postMoneyVoucherTx(tx: Tx, session: Session, input: VoucherInput) {
  const bid = session.business!.id;
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  const at = docDateOf(input.date);
  const total = input.rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toDecimalPlaces(2);
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: input.direction === "in" ? "receipt_voucher" : "payment_voucher", fyStartMonth: session.business!.fyStartMonth ?? 4, now: at },
    async (n) => (await tx.select({ id: s.moneyVouchers.id }).from(s.moneyVouchers).where(and(eq(s.moneyVouchers.businessId, bid), eq(s.moneyVouchers.docNo, n))).limit(1)).length > 0);
  const [v] = await tx.insert(s.moneyVouchers).values({ businessId: bid, locationId: input.locationId, direction: input.direction, docNo, voucherDate: at, total: total.toFixed(4), note: input.note, createdBy: session.user.id }).returning({ id: s.moneyVouchers.id });
  const ids: number[] = [];
  for (const [i, r] of input.rows.entries()) {
    try { ids.push(...(await postRow(tx, session, { id: v!.id, direction: input.direction, at, locationId: input.locationId }, r))); }
    catch (e) { if (e instanceof AppError) throw new AppError(`Row ${i + 1}: ${e.message}`, `rows.${i}`); throw e; }
  }
  if (ids.length) await tx.update(s.payments).set({ voucherId: v!.id, locationId: input.locationId }).where(inArray(s.payments.id, ids));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: v!.id, action: "created", changes: { docNo, direction: input.direction, rows: input.rows.length, total: total.toFixed(2) } });
  return { id: v!.id, docNo, total: total.toFixed(2), payments: ids.length };
}

/**
 * Cancel a whole voucher: every payment on it is removed (soft delete) and the bills it paid reopen; expenses that the
 * voucher itself created are cancelled with it. Earlier expenses / bills are never touched beyond their allocation.
 */
export async function cancelMoneyVoucherTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [v] = await tx.select().from(s.moneyVouchers).where(and(eq(s.moneyVouchers.id, id), eq(s.moneyVouchers.businessId, bid))).for("update");
  if (!v) throw new AppError("Voucher not found");
  if (v.cancelledAt) throw new AppError("This voucher is already cancelled");
  const pays = await tx.select({ id: s.payments.id }).from(s.payments).where(and(eq(s.payments.voucherId, id), isNull(s.payments.deletedAt)));
  const pids = pays.map((p) => p.id);
  if (pids.length) {
    const allocs = await tx.select({ documentId: s.paymentAllocations.documentId, type: s.documents.type, meta: s.documents.meta }).from(s.paymentAllocations)
      .innerJoin(s.documents, eq(s.documents.id, s.paymentAllocations.documentId)).where(inArray(s.paymentAllocations.paymentId, pids));
    await tx.delete(s.paymentAllocations).where(inArray(s.paymentAllocations.paymentId, pids));
    await tx.update(s.payments).set({ deletedAt: new Date(), updatedAt: new Date() }).where(inArray(s.payments.id, pids));
    for (const a of allocs) {
      const own = a.type === "expense" && (a.meta as Record<string, unknown> | null)?.voucherId === id;
      if (own) await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: `Voucher ${v.docNo} cancelled` }).where(eq(s.documents.id, a.documentId));
      await refreshPaid(tx, a.documentId);
    }
  }
  await tx.update(s.moneyVouchers).set({ cancelledAt: new Date(), updatedAt: new Date() }).where(eq(s.moneyVouchers.id, id));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "money_voucher", entityId: id, action: "cancelled", changes: { docNo: v.docNo, payments: pids.length } });
  return { id, docNo: v.docNo };
}
