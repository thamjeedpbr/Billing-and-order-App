import "server-only";
import { taxSystemOf, vatPresetOf } from "@/lib/tax-system";
import { and, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { nextNumber } from "./numbering";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { payLinesOf, type SplitPay } from "@/lib/payments/split";
import { openRegisterFor } from "./register";
import type { Tx } from "./stock";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { followPurchasesTx } from "./fixed-assets";
import { assertAccountsMine } from "@/lib/auth/locations";

/** Expense posting, kept out of the "use server" file so the Money window can post it inside its own voucher transaction. */
export type ExpenseInput = {
  expenseCategoryId: number | null; locationId: number; docDate: string; amount: Decimal.Value; taxAmount: Decimal.Value;
  contactId: number | null; expenseForUserId: number | null; referenceNo: string | null; notes: string | null;
  payNow: boolean; paymentMethodId: number | null; accountId: number | null; paymentRef: string | null;
  /** Multi-pay: paid with several methods, adding up to the total (then paymentMethodId / accountId / paymentRef are not used). */
  split?: SplitPay[] | null;
  meta?: Record<string, unknown>;
  /** Bought a shop asset: the Fixed Assets ledger it adds to, in place of a category (modules/expenses.md §Buying an asset). */
  assetLedgerId?: number | null;
};

export type Owned = { locationId: number; expenseCategoryId: number | null; assetLedgerId?: number | null; contactId: number | null; expenseForUserId: number | null };
/** Ids arrive from the client: each must be a row of this business (and a location the user may post to). */
export async function assertOwned(tx: Tx, session: Session, input: Owned) {
  const bid = session.business!.id;
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  const owned = async (table: typeof s.locations | typeof s.expenseCategories | typeof s.contacts | typeof s.users, id: number | null | undefined, label: string, field: string) => {
    if (id != null && !(await tx.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.businessId, bid))))[0]) throw new AppError(`Pick a valid ${label}`, field);
  };
  await owned(s.locations, input.locationId, "location", "locationId");
  if (input.assetLedgerId != null) await assertAsset(tx, bid, input);
  else if (input.expenseCategoryId == null) throw new AppError("Pick a category", "expenseCategoryId");
  await owned(s.expenseCategories, input.expenseCategoryId, "category", "expenseCategoryId");
  await owned(s.contacts, input.contactId, "contact", "contactId");
  await owned(s.users, input.expenseForUserId, "user", "expenseForUserId");
}
/** An asset goes to a live Fixed Assets ledger, and only there: no category, and not on a staff member's ledger. */
async function assertAsset(tx: Tx, businessId: number, input: Owned) {
  // the row lock keeps the ledger from being deleted or moved to another group while this is saved
  const [l] = await tx.select({ group: s.ledgers.groupKey }).from(s.ledgers).where(and(eq(s.ledgers.id, input.assetLedgerId!), eq(s.ledgers.businessId, businessId), isNull(s.ledgers.deletedAt))).for("share");
  if (l?.group !== "fixed_assets") throw new AppError("Pick an asset from Fixed Assets", "assetLedgerId");
  if (input.expenseCategoryId != null) throw new AppError("Pick an asset or an expense category, not both", "expenseCategoryId");
  if (input.expenseForUserId != null) throw new AppError("An asset can't be put on a staff member's account", "expenseForUserId");
}
/** A date-only input keeps the current time of day so same-day expenses stay in entry order. */
export function docDateOf(v: string, keepTimeOf: Date = new Date(), tz?: string | null) {
  return atLocalDate(v, tz, keepTimeOf);
}


/**
 * An expense's tax as a component with its rate, frozen on the document (review M13). In a VAT business it is the
 * business's VAT (the component its bills use, seed-defaults.ts seedVat), so it posts to the same input-VAT ledger as
 * purchases; the rate is what the amounts say. GST businesses keep the plain "Tax" ledger: an expense does not say
 * whether it was CGST + SGST or IGST.
 */
export function expenseTaxBreakup(business: Parameters<typeof taxSystemOf>[0], amount: Decimal.Value, tax: Decimal.Value) {
  const t = new Decimal(tax || 0), a = new Decimal(amount || 0);
  if (t.lte(0) || taxSystemOf(business) !== "vat") return [];
  const code = vatPresetOf(business).tax.toUpperCase().replace(/[^A-Z0-9]/g, "") || "VAT";
  return [{ component: code, rate: a.gt(0) ? t.div(a).mul(100).toDecimalPlaces(2).toNumber() : 0, amount: t.toFixed(4) }];
}

/** Create an expense document (+ pay it on the spot when payNow). Returns the payment ids when paid (several with a split). */
export async function createExpenseTx(tx: Tx, session: Session, input: ExpenseInput, opts: { authorisedBy?: "investments.settle" } = {}) {
  const bid = session.business!.id;
  if (input.payNow && !input.paymentMethodId && !input.split?.length) throw new AppError("Pick how it was paid", "paymentMethodId");
  // settling an investment deal books its profit share itself: the settle permission is the authority there
  if (input.payNow && !opts.authorisedBy && !can(session, "expense.pay")) throw new AppError("You need permission: expense.pay");
  await assertOwned(tx, session, input);
  const total = new Decimal(input.amount).plus(input.taxAmount).toDecimalPlaces(2);
  const pays = input.payNow ? payLinesOf(input.split, total, { paymentMethodId: input.paymentMethodId!, accountId: input.accountId, referenceNo: input.paymentRef }) : [];
  const methods = await paymentMethodsFor(tx, bid, pays.map((p) => ({ ...p, amount: 1, tendered: null })), { locationId: input.locationId, anyBranch: opts.authorisedBy === "investments.settle" });
  if (methods.some((m) => m.kind === "credit")) throw new AppError("Pick how it was paid", "paymentMethodId");
  // cash taken out of the drawer belongs to the cashier's open register (day-close variance)
  const reg = input.payNow ? await openRegisterFor(tx, session.user.id) : null;
  const at = docDateOf(input.docDate, new Date(), session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at, input.payNow ? { id: input.locationId } : undefined); // nothing new in a closed period (Lock books)
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "expense", fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [d] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, type: "expense", status: "final", docNo, locationId: input.locationId, contactId: input.contactId, expenseCategoryId: input.expenseCategoryId, assetLedgerId: input.assetLedgerId ?? null, expenseForUserId: input.expenseForUserId, docDate: at, referenceNo: input.referenceNo, notes: input.notes,
    subtotal: total.toString(), taxAmount: new Decimal(input.taxAmount).toDecimalPlaces(2).toString(), taxBreakup: expenseTaxBreakup(session.business, input.amount, input.taxAmount), grandTotal: total.toString(), createdBy: session.user.id, finalisedAt: at, meta: input.meta ?? {} }).returning({ id: s.documents.id });
  const paymentIds: number[] = [];
  if (input.payNow) {
    await assertAccountsMine(tx, session, pays.map((p) => p.accountId));
    for (const l of pays) {
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: input.locationId, contactId: input.contactId, direction: "out", paymentMethodId: l.paymentMethodId, accountId: l.accountId ?? methods.find((m) => m.id === l.paymentMethodId)?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: String(l.amount), paidAt: at, referenceNo: l.referenceNo, createdBy: session.user.id }).returning({ id: s.payments.id });
      await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d!.id, amount: String(l.amount) });
      paymentIds.push(p!.id);
    }
    await refreshPaid(tx, d!.id);
  }
  if (input.assetLedgerId != null) await followPurchasesTx(tx, bid, { documentId: d!.id, add: true }); // on the Fixed assets list
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "expense", entityId: d!.id, action: "created", changes: { docNo, total: total.toString(), paid: input.payNow } });
  return { id: d!.id, docNo, paymentId: paymentIds[0] ?? null, paymentIds };
}

/** A month marked paid on an expense must not be paid already — by a payroll run or another salary expense. */
export async function assertMonthUnpaid(tx: Tx, bid: number, userId: number, month: string) {
  const end = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10);
  const [hit] = await tx.execute<{ what: string }>(sql`
    select 'payroll run ' || r.run_no as what from payroll_lines l join payroll_runs r on r.id = l.run_id
     where l.business_id = ${bid} and l.user_id = ${userId} and l.cancelled_at is null and r.period_from <= ${end}::date and r.period_to >= ${`${month}-01`}::date
    union all
    select 'expense ' || d.doc_no from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final'
       and d.expense_for_user_id = ${userId} and d.meta->>'salaryMonth' = ${month}
    limit 1`);
  if (hit) throw new AppError(`Salary for that month is already paid (${hit.what})`, "amount");
}
