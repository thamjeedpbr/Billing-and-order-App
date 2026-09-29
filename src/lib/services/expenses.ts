"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, or, sql, gte, lte } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { nextNumber } from "./numbering";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { paymentOptions } from "./purchase-options";
import type { Tx } from "./stock";

/** Own-only / branch-restricted staff see and act on their own expenses only (same rule as the list). */
const canSeeExpense = (session: Session, d: { createdBy: number; locationId: number | null }) =>
  (can(session, "expense.view_all") || d.createdBy === session.user.id) && (d.locationId == null || can(session, "location.access_all") || session.locationIds.includes(d.locationId));

/** modules/expenses.md — expense = document(type 'expense', status 'final') + optional payment on the spot. */
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const schema = z.object({
  expenseCategoryId: z.coerce.number({ message: "Pick a category" }).int(),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  docDate: z.string().min(1, "Required"),
  amount: z.coerce.number({ message: "Enter the amount" }).positive("Amount must be > 0"),
  taxAmount: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)).default(0),
  contactId: optInt, expenseForUserId: optInt,
  referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  payNow: z.boolean().default(true), paymentMethodId: optInt, accountId: optInt, paymentRef: z.string().trim().nullable().default(null),
});

type Owned = { locationId: number; expenseCategoryId: number; contactId: number | null; expenseForUserId: number | null };
/** Ids arrive from the client: each must be a row of this business (and a location the user may post to). */
async function assertOwned(tx: Tx, session: Session, input: Owned) {
  const bid = session.business!.id;
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  const owned = async (table: typeof s.locations | typeof s.expenseCategories | typeof s.contacts | typeof s.users, id: number | null | undefined, label: string, field: string) => {
    if (id != null && !(await tx.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.businessId, bid))))[0]) throw new AppError(`Pick a valid ${label}`, field);
  };
  await owned(s.locations, input.locationId, "location", "locationId");
  await owned(s.expenseCategories, input.expenseCategoryId, "category", "expenseCategoryId");
  await owned(s.contacts, input.contactId, "contact", "contactId");
  await owned(s.users, input.expenseForUserId, "user", "expenseForUserId");
}
/** A date-only input keeps the current time of day so same-day expenses stay in entry order. */
function docDateOf(v: string, keepTimeOf: Date = new Date()) {
  const at = new Date(v);
  if (v.length <= 10) at.setHours(keepTimeOf.getHours(), keepTimeOf.getMinutes(), keepTimeOf.getSeconds(), 0);
  return at;
}

export const createExpense = action({
  schema, permission: "expense.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    if (input.payNow && !input.paymentMethodId) throw new AppError("Pick how it was paid", "paymentMethodId");
    if (input.payNow && !can(session, "expense.pay")) throw new AppError("You need permission: expense.pay");
    return db.transaction(async (tx) => {
      await assertOwned(tx, session, input);
      const [method] = input.payNow ? await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId!, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }]) : [];
      if (method?.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
      // cash taken out of the drawer belongs to the cashier's open register (day-close variance)
      const reg = input.payNow ? await openRegisterFor(tx, session.user.id) : null;
      const at = docDateOf(input.docDate);
      const total = new Decimal(input.amount).plus(input.taxAmount).toDecimalPlaces(2);
      const docNo = await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "expense", fyStartMonth: session.business!.fyStartMonth ?? 4 });
      const [d] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, type: "expense", status: "final", docNo, locationId: input.locationId, contactId: input.contactId, expenseCategoryId: input.expenseCategoryId, expenseForUserId: input.expenseForUserId, docDate: at, referenceNo: input.referenceNo, notes: input.notes,
        subtotal: total.toString(), taxAmount: String(input.taxAmount), grandTotal: total.toString(), createdBy: session.user.id, finalisedAt: at }).returning({ id: s.documents.id });
      if (input.payNow) {
        const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: input.locationId, contactId: input.contactId, direction: "out", paymentMethodId: input.paymentMethodId!, accountId: input.accountId ?? method?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: total.toString(), paidAt: at, referenceNo: input.paymentRef, createdBy: session.user.id }).returning({ id: s.payments.id });
        await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d!.id, amount: total.toString() });
        await refreshPaid(tx, d!.id);
      }
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "expense", entityId: d!.id, action: "created", changes: { docNo, total: total.toString(), paid: input.payNow } });
      return { id: d!.id, docNo };
    });
  },
});
export async function expenseFormAction(_prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const res = await createExpense({ expenseCategoryId: fd.get("expenseCategoryId"), locationId: fd.get("locationId"), docDate: fd.get("docDate"), amount: fd.get("amount"), taxAmount: fd.get("taxAmount"), contactId: fd.get("contactId") || null, expenseForUserId: fd.get("expenseForUserId") || null,
    referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, payNow: fd.get("payNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null, paymentRef: fd.get("paymentRef") || null });
  if (res.ok) revalidatePath("/expenses");
  return res;
}

/**
 * Edit a saved expense: category, location, date, amount, tax, who it was paid to / for, reference and notes. Payments
 * already made stay as they are (edit them from the payment), so the new total may not drop below what is paid; the
 * payments follow the new "paid to" so the contact's ledger stays right.
 */
export const updateExpense = action({
  schema: schema.omit({ payNow: true, paymentMethodId: true, accountId: true, paymentRef: true }).extend({ id: z.coerce.number().int() }),
  permission: "expense.update",
  run: async ({ id, ...input }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update"))[0];
      if (!d || !canSeeExpense(session, d)) throw new AppError("Expense not found");
      if (d.status === "cancelled") throw new AppError("A cancelled expense cannot be edited");
      await assertOwned(tx, session, input);
      const total = new Decimal(input.amount).plus(input.taxAmount).toDecimalPlaces(2);
      if (total.lt(new Decimal(d.paidTotal).minus(0.005))) throw new AppError(`Total can't be less than what is already paid (${new Decimal(d.paidTotal).toFixed(2)})`, "amount");
      const at = input.docDate === d.docDate.toISOString().slice(0, 10) ? d.docDate : docDateOf(input.docDate, d.docDate);
      await tx.update(s.documents).set({ locationId: input.locationId, contactId: input.contactId, expenseCategoryId: input.expenseCategoryId, expenseForUserId: input.expenseForUserId, docDate: at, finalisedAt: at,
        referenceNo: input.referenceNo, notes: input.notes, subtotal: total.toString(), taxAmount: String(input.taxAmount), grandTotal: total.toString(), updatedAt: new Date() }).where(eq(s.documents.id, id));
      if (input.contactId !== d.contactId) {
        await tx.execute(sql`update payments set contact_id = ${input.contactId}, updated_at = now() where business_id = ${bid} and id in (select payment_id from payment_allocations where document_id = ${id})`);
      }
      await refreshPaid(tx, id);
      const changes: Record<string, unknown> = {};
      const before = { total: new Decimal(d.grandTotal).toFixed(2), contactId: d.contactId, expenseForUserId: d.expenseForUserId, expenseCategoryId: d.expenseCategoryId, locationId: d.locationId, docDate: d.docDate.toISOString().slice(0, 10), referenceNo: d.referenceNo, notes: d.notes };
      const after = { total: total.toFixed(2), contactId: input.contactId, expenseForUserId: input.expenseForUserId, expenseCategoryId: input.expenseCategoryId, locationId: input.locationId, docDate: at.toISOString().slice(0, 10), referenceNo: input.referenceNo, notes: input.notes };
      for (const k of Object.keys(after) as Array<keyof typeof after>) if (before[k] !== after[k]) changes[k] = { from: before[k], to: after[k] };
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "expense", entityId: id, action: "updated", changes });
      return { id, docNo: d.docNo ?? "" };
    });
  },
});
export async function expenseUpdateFormAction(id: number, _prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const res = await updateExpense({ id, expenseCategoryId: fd.get("expenseCategoryId"), locationId: fd.get("locationId"), docDate: fd.get("docDate"), amount: fd.get("amount"), taxAmount: fd.get("taxAmount"), contactId: fd.get("contactId") || null, expenseForUserId: fd.get("expenseForUserId") || null,
    referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null });
  if (res.ok) { revalidatePath("/expenses"); revalidatePath(`/expenses/${id}`); }
  return res;
}

const PAY_LINE = { amount: z.coerce.number().positive(), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) };
type PayLine = { amount: number; paymentMethodId: number; accountId: number | null; referenceNo: string | null };

async function payExpenseTx(tx: Tx, session: Session, id: number, line: PayLine & { paidAt: string }) {
  const bid = session.business!.id;
  const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update"))[0];
  if (!d || d.status === "cancelled" || !canSeeExpense(session, d)) throw new AppError("Expense not found");
  const [method] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }]);
  if (method?.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  const due = new Decimal(d.grandTotal).minus(d.paidTotal); if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: d.contactId, direction: "out", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? method?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: String(line.amount), paidAt: new Date(line.paidAt), referenceNo: line.referenceNo, createdBy: session.user.id }).returning({ id: s.payments.id });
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
      // remove its payments (cash comes back to the account)
      const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId }).from(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
      await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
      if (allocs.length) await tx.update(s.payments).set({ deletedAt: new Date() }).where(inArray(s.payments.id, allocs.map((a) => a.paymentId)));
      await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), paidTotal: "0", paymentStatus: "due" }).where(eq(s.documents.id, id));
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "expense", entityId: id, action: "cancelled" });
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
  else if (q.status === "cancelled") conds.push(eq(s.documents.status, "cancelled"));
  if (q.from) conds.push(gte(s.documents.docDate, new Date(q.from)));
  if (q.to) conds.push(lte(s.documents.docDate, new Date(q.to + "T23:59:59")));
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.documents.referenceNo, `%${q.search}%`), ilike(s.documents.notes, `%${q.search}%`), ilike(s.expenseCategories.name, `%${q.search}%`), sql`exists (select 1 from contacts sc where sc.id = ${s.documents.contactId} and sc.display_name ilike ${`%${q.search}%`})`)!);
  const where = and(...conds);
  const rows = await db.select({ d: s.documents, category: s.expenseCategories.name, location: s.locations.name, contact: s.contacts.displayName, contactMobile: s.contacts.mobile, by: s.users.firstName, forUser: sql<string | null>`(select first_name || coalesce(' ' || last_name, '') from users u where u.id = ${s.documents.expenseForUserId})`, contactKind: s.contacts.kind })
    .from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(desc(s.documents.docDate), desc(s.documents.id)).limit(pageSize).offset((page - 1) * pageSize);
  const agg = await db.select({ n: sql<number>`count(*)`, total: sql<string>`coalesce(sum(grand_total) filter (where status = 'final'), 0)`, due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)` }).from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).where(where);
  const month = await db.select({ v: sql<string>`coalesce(sum(grand_total), 0)` }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), eq(s.documents.status, "final"), can(session, "expense.view_all") ? undefined : eq(s.documents.createdBy, session.user.id), can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]), sql`doc_date >= date_trunc('month', now() at time zone ${session.business!.timeZone ?? "Asia/Kolkata"}) at time zone ${session.business!.timeZone ?? "Asia/Kolkata"}`));
  return { rows, total: Number(agg[0]?.n ?? 0), page, pageSize, kpi: { total: agg[0]!.total, due: agg[0]!.due, month: month[0]!.v } };
}
export async function getExpense(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "expense")) });
  if (!d || !canSeeExpense(session, d)) return null;
  const category = d.expenseCategoryId ? await db.query.expenseCategories.findFirst({ where: eq(s.expenseCategories.id, d.expenseCategoryId) }) : null;
  const location = d.locationId ? await db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : null;
  const contact = d.contactId ? await db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : null;
  const pays = await db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount })
    .from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId))
    .where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt)));
  const by = await db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) });
  const forUser = d.expenseForUserId ? await db.query.users.findFirst({ where: eq(s.users.id, d.expenseForUserId) }) : null;
  return { ...d, category, location, contact, payments: pays, createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "", forUserName: forUser ? `${forUser.firstName} ${forUser.lastName ?? ""}`.trim() : null };
}
export async function expenseOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const categories = await db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true))).orderBy(s.expenseCategories.name);
  const locs = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  const { methods, accounts } = await paymentOptions(session); // with kind / default account, as the payment sheet needs
  return { categories, locations: can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id)), methods, accounts, defaultLocationId: session.user.defaultLocationId ?? locs[0]?.id ?? null, sym: session.business!.currencySymbol };
}
