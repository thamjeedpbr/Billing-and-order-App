"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { paymentOptions } from "./purchase-options";
import type { Tx } from "./stock";
import { assertMonthUnpaid, assertOwned, createExpenseTx, docDateOf, expenseTaxBreakup } from "./expense-post";
import { creditJournalOf } from "./expense-credit";
import { cancelExpenseTx } from "./expense-cancel";
import { atLocalDate, localDay } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { assertPurchaseChange, followPurchasesTx, postDepreciationTx } from "./fixed-assets";
import { ensureDefaultLedgers } from "./accounts-reports";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine } from "@/lib/auth/locations";
import { moneyAmount } from "@/lib/money-input";
import { splitField } from "@/lib/payments/split";
import { SHOP_ORDER, SHOP_PICK } from "@/lib/services/shop-pick";

/** Own-only / branch-restricted staff see and act on their own expenses only (same rule as the list). */
const canSeeExpense = (session: Session, d: { createdBy: number; locationId: number | null }) =>
  (can(session, "expense.view_all") || d.createdBy === session.user.id) && (d.locationId == null || can(session, "location.access_all") || session.locationIds.includes(d.locationId));

/** modules/expenses.md — expense = document(type 'expense', status 'final') + optional payment on the spot. */
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const schema = z.object({
  expenseCategoryId: optInt.default(null), // needed unless it is an asset (expense-post.ts assertOwned)
  /** Buying a shop asset: a ledger under Fixed Assets, in place of the category */
  assetLedgerId: optInt.default(null),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  docDate: z.string().min(1, "Required"),
  amount: moneyAmount("Amount must be > 0", "Enter the amount"),
  taxAmount: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)).default(0),
  contactId: optInt, expenseForUserId: optInt,
  referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  payNow: z.boolean().default(true), paymentMethodId: optInt, accountId: optInt, paymentRef: z.string().trim().nullable().default(null),
  /** Multi-pay: JSON from the form — several methods adding up to the total, in place of the one method above */
  split: splitField,
  /** A salary head paid to a staff member for one whole month (expense-salary.ts): marks that month as paid, as Post salaries does. */
  salaryMonth: z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}$/).nullable()).default(null),
});

export const createExpense = action({
  schema, permission: "expense.create",
  run: async (input, session) => {
    const db = await getDb();
    if (input.payNow && !input.paymentMethodId && !input.split) throw new AppError("Pick how it was paid", "paymentMethodId");
    if (input.payNow && !can(session, "expense.pay")) throw new AppError("You need permission: expense.pay");
    const { salaryMonth, ...rest } = input;
    return db.transaction(async (tx) => {
      if (salaryMonth && rest.expenseForUserId) await assertMonthUnpaid(tx, session.business!.id, rest.expenseForUserId, salaryMonth);
      const r = await createExpenseTx(tx, session, { ...rest, ...(salaryMonth && rest.expenseForUserId ? { meta: { salaryMonth } } : {}) });
      return { id: r.id, docNo: r.docNo };
    });
  },
});
export async function expenseFormAction(_prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const res = await createExpense({ expenseCategoryId: fd.get("expenseCategoryId") || null, assetLedgerId: fd.get("assetLedgerId") || null, locationId: fd.get("locationId"), docDate: fd.get("docDate"), amount: fd.get("amount"), taxAmount: fd.get("taxAmount"), contactId: fd.get("contactId") || null, expenseForUserId: fd.get("expenseForUserId") || null,
    referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, payNow: fd.get("payNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null, paymentRef: fd.get("paymentRef") || null, split: fd.get("payNow") === "on" ? fd.get("paySplit") : null, salaryMonth: fd.get("salaryMonth") || null });
  if (res.ok) revalidatePath("/expenses");
  return res;
}

/**
 * Edit a saved expense: category, location, date, amount, tax, who it was paid to / for, reference and notes. Payments
 * already made stay as they are (edit them from the payment), so the new total may not drop below what is paid; the
 * payments follow the new "paid to" so the contact's ledger stays right.
 */
export const updateExpense = action({
  schema: schema.omit({ payNow: true, paymentMethodId: true, accountId: true, paymentRef: true, split: true, salaryMonth: true }).extend({ id: z.coerce.number().int() }),
  permission: "expense.update",
  run: async ({ id, ...input }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update"))[0];
      if (!d || !canSeeExpense(session, d)) throw new AppError("Expense not found");
      if (d.status === "cancelled") throw new AppError("A cancelled expense cannot be edited");
      // modules/investments.md: an investor's profit share is paid into their wallet with it — it stays as the deal made it
      if ((d.meta as { investmentDealId?: number } | null)?.investmentDealId) throw new AppError("This is an investor's profit share from a settled deal — it can't be edited");
      await assertOpenPeriod(tx, bid, d.docDate);
      await assertOpenPeriod(tx, bid, input.docDate);
      // the two are kept apart in the reports and by staff ledgers, salaries and credit journals: one can't turn into the other
      if ((d.assetLedgerId != null) !== (input.assetLedgerId != null)) throw new AppError(d.assetLedgerId != null ? "This is an asset — to make it an expense, cancel it and enter it again" : "This is an expense — to make it an asset, cancel it and enter it again");
      await assertOwned(tx, session, input);
      const total = new Decimal(input.amount).plus(input.taxAmount).toDecimalPlaces(2);
      // on credit to a contact (expense-credit.ts): its journal carries the amount to that contact — keep the two in step
      const creditJournalId = creditJournalOf(d.meta);
      if (creditJournalId != null) {
        if (!total.eq(new Decimal(d.grandTotal).toDecimalPlaces(2))) throw new AppError("This expense is on credit to a contact — cancel it and enter it again to change the amount", "amount");
        if (input.contactId !== d.contactId) throw new AppError("This expense is on credit to this contact — cancel it and enter it again for someone else", "contactId");
      }
      if (total.lt(new Decimal(d.paidTotal).minus(0.005))) throw new AppError(`Total can't be less than what is already paid (${new Decimal(d.paidTotal).toFixed(2)})`, "amount");
      if (input.assetLedgerId != null) await assertPurchaseChange(tx, bid, id, { ledgerId: input.assetLedgerId, cost: total.minus(input.taxAmount), day: input.docDate.slice(0, 10) });
      const at = input.docDate === localDay(d.docDate, session.business!.timeZone) ? d.docDate : docDateOf(input.docDate, d.docDate, session.business!.timeZone);
      if (creditJournalId != null) await tx.update(s.journals).set({ journalDate: at, locationId: input.locationId, updatedAt: new Date() }).where(and(eq(s.journals.id, creditJournalId), eq(s.journals.businessId, bid)));
      await tx.update(s.documents).set({ locationId: input.locationId, contactId: input.contactId, expenseCategoryId: input.expenseCategoryId, assetLedgerId: input.assetLedgerId, expenseForUserId: input.expenseForUserId, docDate: at, finalisedAt: at,
        referenceNo: input.referenceNo, notes: input.notes, subtotal: total.toString(), taxAmount: String(input.taxAmount), taxBreakup: expenseTaxBreakup(session.business, input.amount, input.taxAmount), grandTotal: total.toString(), updatedAt: new Date() }).where(eq(s.documents.id, id));
      if (input.contactId !== d.contactId) {
        await tx.execute(sql`update payments set contact_id = ${input.contactId}, updated_at = now() where business_id = ${bid} and id in (select payment_id from payment_allocations where document_id = ${id})`);
      }
      if (input.assetLedgerId != null) { await followPurchasesTx(tx, bid, { documentId: id, add: false }); await postDepreciationTx(tx, bid); }
      await refreshPaid(tx, id);
      const changes: Record<string, unknown> = {};
      const before = { total: new Decimal(d.grandTotal).toFixed(2), contactId: d.contactId, expenseForUserId: d.expenseForUserId, expenseCategoryId: d.expenseCategoryId, assetLedgerId: d.assetLedgerId, locationId: d.locationId, docDate: d.docDate.toISOString().slice(0, 10), referenceNo: d.referenceNo, notes: d.notes };
      const after = { total: total.toFixed(2), contactId: input.contactId, expenseForUserId: input.expenseForUserId, expenseCategoryId: input.expenseCategoryId, assetLedgerId: input.assetLedgerId, locationId: input.locationId, docDate: at.toISOString().slice(0, 10), referenceNo: input.referenceNo, notes: input.notes };
      for (const k of Object.keys(after) as Array<keyof typeof after>) if (before[k] !== after[k]) changes[k] = { from: before[k], to: after[k] };
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "expense", entityId: id, action: "updated", changes });
      return { id, docNo: d.docNo ?? "" };
    });
  },
});
export async function expenseUpdateFormAction(id: number, _prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const res = await updateExpense({ id, expenseCategoryId: fd.get("expenseCategoryId") || null, assetLedgerId: fd.get("assetLedgerId") || null, locationId: fd.get("locationId"), docDate: fd.get("docDate"), amount: fd.get("amount"), taxAmount: fd.get("taxAmount"), contactId: fd.get("contactId") || null, expenseForUserId: fd.get("expenseForUserId") || null,
    referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null });
  if (res.ok) { revalidatePath("/expenses"); revalidatePath(`/expenses/${id}`); }
  return res;
}

const PAY_LINE = { amount: moneyAmount(undefined), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) };
type PayLine = { amount: number; paymentMethodId: number; accountId: number | null; referenceNo: string | null };

async function payExpenseTx(tx: Tx, session: Session, id: number, line: PayLine & { paidAt: string }) {
  const bid = session.business!.id;
  const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update"))[0];
  if (!d || d.status === "cancelled" || !canSeeExpense(session, d)) throw new AppError("Expense not found");
  const [method] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }], { locationId: d.locationId });
  if (method?.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  const due = new Decimal(d.grandTotal).minus(d.paidTotal); if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  await assertOpenPeriod(tx, bid, atLocalDate(line.paidAt, session.business!.timeZone), { id: d.locationId });
  await assertAccountsMine(tx, session, [line.accountId]);
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: d.contactId, direction: "out", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? method?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: String(line.amount), paidAt: atLocalDate(line.paidAt, session.business!.timeZone), referenceNo: line.referenceNo, createdBy: session.user.id }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d.id, amount: String(line.amount) });
  await refreshPaid(tx, d.id);
  return p!.id;
}

export const payExpense = action({
  schema: z.object({ id: z.coerce.number().int(), ...PAY_LINE, paidAt: z.string().min(1) }), permission: "expense.pay",
  run: async ({ id, ...line }, session) => {
    const db = await getDb();
    const pid = await db.transaction((tx) => payExpenseTx(tx, session, id, line));
    revalidatePath("/expenses"); revalidatePath(`/expenses/${id}`);
    return { id: pid };
  },
});

/** Split payment from the payment sheet: every line or none. */
export const payExpenseSplit = action({
  schema: z.object({ id: z.coerce.number().int(), paidAt: z.string().min(1), lines: z.array(z.object(PAY_LINE)).min(1, "Enter an amount") }), permission: "expense.pay",
  run: async ({ id, paidAt, lines }, session) => {
    const db = await getDb();
    const ids = await db.transaction(async (tx) => { const out: number[] = []; for (const l of lines) out.push(await payExpenseTx(tx, session, id, { ...l, paidAt })); return out; });
    revalidatePath("/expenses"); revalidatePath(`/expenses/${id}`);
    return { ids, total: lines.reduce((a, l) => a.plus(l.amount), new Decimal(0)).toFixed(2) };
  },
});

export const cancelExpense = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "expense.cancel",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update"))[0];
      if (!d || d.status === "cancelled" || !canSeeExpense(session, d)) throw new AppError("Not found");
      // docs/32: a salary from a payroll run goes with its run (Staff › Payroll › Cancel run), so the run stays right
      const run = (d.meta as { payrollRunNo?: string } | null)?.payrollRunNo;
      if (run) throw new AppError(`This salary is part of payroll run ${run} — cancel the run instead`);
      await cancelExpenseTx(tx, session, d);
      revalidatePath("/expenses"); revalidatePath(`/expenses/${id}`);
      return { ok: true };
    });
  },
});

export async function listExpenses(session: Session, q: { search?: string; categoryId?: number | null; contactId?: number | null; userId?: number | null; status?: string; from?: string; to?: string; page?: number }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const page = Math.max(1, q.page ?? 1), pageSize = 30;
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, "expense")];
  if (!can(session, "expense.view_all")) conds.push(eq(s.documents.createdBy, session.user.id));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.categoryId) conds.push(eq(s.documents.expenseCategoryId, q.categoryId));
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  // staff filter, same rule as the expense report: the staff member it was for, else whoever recorded it
  if (q.userId) conds.push(sql`coalesce(${s.documents.expenseForUserId}, ${s.documents.createdBy}) = ${q.userId}`);
  if (q.status === "due") conds.push(and(sql`${s.documents.paymentStatus} <> 'paid'`, eq(s.documents.status, "final"))!);
  else if (q.status === "paid") conds.push(and(eq(s.documents.paymentStatus, "paid"), eq(s.documents.status, "final"))!);
  else if (q.status === "asset") conds.push(sql`${s.documents.assetLedgerId} is not null`, eq(s.documents.status, "final"));
  else if (q.status === "cancelled") conds.push(eq(s.documents.status, "cancelled"));
  // From / To are local calendar days on the business clock (docs/06 §18), not UTC days
  const day = sql`(${s.documents.docDate} at time zone ${session.business!.timeZone ?? "Asia/Kolkata"})::date`;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  if (q.from && DAY.test(q.from)) conds.push(sql`${day} >= ${q.from}::date`);
  if (q.to && DAY.test(q.to)) conds.push(sql`${day} <= ${q.to}::date`);
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.documents.referenceNo, `%${q.search}%`), ilike(s.documents.notes, `%${q.search}%`), ilike(s.expenseCategories.name, `%${q.search}%`), sql`exists (select 1 from ledgers al where al.id = ${s.documents.assetLedgerId} and al.name ilike ${`%${q.search}%`})`, sql`exists (select 1 from contacts sc where sc.id = ${s.documents.contactId} and sc.display_name ilike ${`%${q.search}%`})`)!);
  const where = and(...conds);
  const rows = await db.select({ d: s.documents, category: sql<string | null>`coalesce(${s.expenseCategories.name}, (select al.name from ledgers al where al.id = ${s.documents.assetLedgerId}))`, location: s.locations.name, contact: s.contacts.displayName, contactMobile: s.contacts.mobile, by: s.users.firstName, forUser: sql<string | null>`(select first_name || coalesce(' ' || last_name, '') from users u where u.id = ${s.documents.expenseForUserId})`, contactKind: s.contacts.kind })
    .from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(desc(s.documents.docDate), desc(s.documents.id)).limit(pageSize).offset((page - 1) * pageSize);
  const agg = await db.select({ n: sql<number>`count(*)`, total: sql<string>`coalesce(sum(grand_total) filter (where status = 'final'), 0)`, due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)` }).from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).where(where);
  const month = await db.select({ v: sql<string>`coalesce(sum(grand_total), 0)` }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), isNull(s.documents.assetLedgerId), eq(s.documents.status, "final"), can(session, "expense.view_all") ? undefined : eq(s.documents.createdBy, session.user.id), can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]), sql`doc_date >= date_trunc('month', now() at time zone ${session.business!.timeZone ?? "Asia/Kolkata"}) at time zone ${session.business!.timeZone ?? "Asia/Kolkata"}`));
  return { rows, total: Number(agg[0]?.n ?? 0), page, pageSize, kpi: { total: agg[0]!.total, due: agg[0]!.due, month: month[0]!.v } };
}
export async function getExpense(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense")) });
  if (!d || !canSeeExpense(session, d)) return null;
  const category = d.expenseCategoryId ? await db.query.expenseCategories.findFirst({ where: eq(s.expenseCategories.id, d.expenseCategoryId) }) : null;
  const asset = d.assetLedgerId ? await db.query.ledgers.findFirst({ where: eq(s.ledgers.id, d.assetLedgerId) }) : null;
  const location = d.locationId ? await db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : null;
  const contact = d.contactId ? await db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : null;
  const pays = await db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount })
    .from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId))
    .where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt)));
  const by = await db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) });
  const forUser = d.expenseForUserId ? await db.query.users.findFirst({ where: eq(s.users.id, d.expenseForUserId) }) : null;
  return { ...d, category, asset, location, contact, payments: pays, createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "", forUserName: forUser ? `${forUser.firstName} ${forUser.lastName ?? ""}`.trim() : null };
}
/** `locationId` as in paymentOptions: leave it out on a form with its own branch box. */
export async function expenseOptions(session: Session, locationId?: number | null) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const categories = await db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name, favourite: s.expenseCategories.isFavourite }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true))).orderBy(s.expenseCategories.name);
  const locs = await db.select(SHOP_PICK).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(...SHOP_ORDER);
  const { methods, accounts } = await paymentOptions(session, locationId); // with kind / default account, as the payment sheet needs
  return { categories, locations: can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id)), methods, accounts, defaultLocationId: session.user.defaultLocationId ?? locs[0]?.id ?? null, sym: session.business!.currencySymbol };
}

/** The Fixed Assets ledgers an asset can be bought on, with the ledgers every business starts with put in place first. */
export async function assetOptions(session: Session) {
  assertServerSession(session);
  await ensureDefaultLedgers(session);
  const db = await getDb();
  return db.select({ id: s.ledgers.id, name: s.ledgers.name }).from(s.ledgers).where(and(eq(s.ledgers.businessId, session.business!.id), isNull(s.ledgers.deletedAt), eq(s.ledgers.groupKey, "fixed_assets"))).orderBy(s.ledgers.name);
}
