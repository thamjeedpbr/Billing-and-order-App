import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { createExpenseTx } from "./expense-post";
import { refreshPaid } from "./documents";
import { createJournalTx } from "./journal-post";
import { applyStaffAdvance } from "./money-post";
import type { Tx } from "./stock";

/**
 * An expense on credit (Simple POS › Add expense › Credit): nothing is paid now — the amount goes on someone's account,
 * the way a credit sale goes on a customer's.
 *
 *   staff     an unpaid expense "for" them: Dr expense head, Cr their staff ledger (what we owe them). Money paid to them
 *             later (Pay money › staff › Advance) clears it first; an advance they already took is set against it now.
 *   contact   the expense (Dr head, Cr Expenses Payable) plus a linked journal Dr Expenses Payable, Cr the contact — on
 *             the supplier side (we owe them more) or, for a customer, the customer side (they owe us less). Journals
 *             already flow into the statement, balance, ageing and ledger, so the contact's balance moves with it.
 *             The expense stores the journal (meta.creditJournalId) and counts as settled (meta.onAccount → refreshPaid),
 *             so it is never paid a second time from Expenses; cancelling the expense cancels the journal.
 */
export type CreditParty = { kind: "contact" | "staff"; id: number };
export type CreditExpenseInput = {
  expenseCategoryId: number; locationId: number; docDate: string; amount: number; notes: string | null; party: CreditParty;
};

export async function createCreditExpenseTx(tx: Tx, session: Session, input: CreditExpenseInput) {
  const bid = session.business!.id;
  const amount = new Decimal(input.amount).toDecimalPlaces(2);
  if (amount.lte(0)) throw new AppError("Enter the amount", "amount");

  if (input.party.kind === "staff") {
    const [u] = await tx.select({ id: s.users.id }).from(s.users)
      .where(and(eq(s.users.id, input.party.id), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
    if (!u) throw new AppError("Staff member not found", "partyId");
    const res = await createExpenseTx(tx, session, {
      expenseCategoryId: input.expenseCategoryId, locationId: input.locationId, docDate: input.docDate, amount: amount.toNumber(), taxAmount: 0,
      contactId: null, expenseForUserId: u.id, referenceNo: null, notes: input.notes,
      payNow: false, paymentMethodId: null, accountId: null, paymentRef: null, meta: { onCredit: "staff" },
    });
    await applyStaffAdvance(tx, bid, u.id, res.id);
    return { id: res.id, docNo: res.docNo, journalNo: null as string | null };
  }

  const [c] = await tx.select({ id: s.contacts.id, kind: s.contacts.kind, isDefault: s.contacts.isDefault }).from(s.contacts)
    .where(and(eq(s.contacts.id, input.party.id), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
  if (!c) throw new AppError("Contact not found", "partyId");
  // the walk-in customer is everyone and no one — nothing can be owed on it
  if (c.isDefault) throw new AppError("Pick a named customer or supplier, not the walk-in customer", "partyId");
  const side = c.kind === "customer" ? "c" : "s";
  const res = await createExpenseTx(tx, session, {
    expenseCategoryId: input.expenseCategoryId, locationId: input.locationId, docDate: input.docDate, amount: amount.toNumber(), taxAmount: 0,
    contactId: c.id, expenseForUserId: null, referenceNo: null, notes: input.notes,
    payNow: false, paymentMethodId: null, accountId: null, paymentRef: null,
  });
  const [head] = await tx.select({ name: s.expenseCategories.name }).from(s.expenseCategories).where(eq(s.expenseCategories.id, input.expenseCategoryId));
  const narration = [`Expense ${res.docNo} on credit`, head?.name, input.notes].filter(Boolean).join(" · ").slice(0, 300);
  const j = await createJournalTx(tx, session, {
    date: input.docDate, locationId: input.locationId, narration,
    rows: [{ drKey: "sys:expenses_payable", crKey: `contact:${c.id}:${side}`, amount: amount.toNumber(), narration }],
  });
  await tx.execute(sql`update documents set meta = meta || ${JSON.stringify({ onCredit: side === "c" ? "customer" : "supplier", creditJournalId: j.id, creditJournalNo: j.docNo, onAccount: amount.toFixed(4) })}::jsonb where id = ${res.id}`);
  await refreshPaid(tx, res.id);
  return { id: res.id, docNo: res.docNo, journalNo: j.docNo };
}

/** The journal an on-credit expense put on a contact's account (null for any other expense). */
export function creditJournalOf(meta: unknown): number | null {
  const v = (meta as Record<string, unknown> | null)?.creditJournalId;
  return v == null ? null : Number(v);
}
