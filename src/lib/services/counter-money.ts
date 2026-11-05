"use server";
import { revalidatePath } from "next/cache";
import { and, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, requireSession } from "@/lib/auth/session";
import { localDate } from "@/lib/reports/range";
import { postMoneyVoucherTx } from "./money-post";
import { contactLedger } from "./ledger";
import { heldForContact } from "./settle-post";

/**
 * The counter's Receive money / Pay money sheet (Simple POS › More): one person, one amount, one way of paying.
 * Same postings as the Money window (a receipt / payment voucher through postMoneyVoucherTx) — so it lands in the
 * cash register, the ledgers and statements exactly like a voucher typed in the back office.
 */

/** `refund`: a customer on Pay money — the money given is their advance handed back (needs payment.refund). */
export type CounterParty = { kind: "contact" | "expense" | "staff"; id: number; name: string; sub: string | null; refund?: boolean };

/**
 * Who can be picked: customers on Receive; on Pay, suppliers, customers (giving their advance back, with payment.refund),
 * staff and expense heads (the last two with expense.create).
 */
export async function counterParties(q: string, direction: "in" | "out"): Promise<CounterParty[]> {
  const session = await requireSession();
  if (!can(session, "payment.create")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const contactsOk = can(session, "payment.pay_contact_due");
  const expenseOk = direction === "out" && can(session, "expense.create");
  const kinds = direction === "in" ? ["customer", "both"] : ["supplier", "both"];
  const refundOk = direction === "out" && can(session, "payment.refund");
  const [contacts, refundees, heads, staff] = await Promise.all([
    contactsOk ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, kind: s.contacts.kind }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false),
        sql`${s.contacts.kind} in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})`,
        has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
      .orderBy(s.contacts.displayName).limit(has ? 20 : 12) : [],
    refundOk ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), eq(s.contacts.kind, "customer"),
        has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
      .orderBy(s.contacts.displayName).limit(has ? 20 : 8) : [],
    expenseOk ? db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true), has ? ilike(s.expenseCategories.name, term) : undefined))
      .orderBy(s.expenseCategories.name).limit(has ? 20 : 8) : [],
    // salary, daily wage or an advance to a staff member — the Money window's Staff rows
    expenseOk ? db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined))
      .orderBy(s.users.firstName).limit(has ? 20 : 8) : [],
  ]);
  return [
    ...contacts.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: direction === "out" ? ["Supplier", c.mobile].filter(Boolean).join(" · ") : c.mobile })),
    ...refundees.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: ["Customer", c.mobile].filter(Boolean).join(" · "), refund: true })),
    ...staff.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: u.username })),
    ...heads.map((h) => ({ kind: "expense" as const, id: h.id, name: h.name, sub: null })),
  ];
}

/**
 * What a contact owes us (Receive) or we owe them (Pay): the statement's closing balance, plus how many bills are open.
 * `refund` (a customer on Pay): `balance` is the advance we hold for them — the most that can be given back.
 */
export async function counterBalance(contactId: number, direction: "in" | "out", refund = false): Promise<{ balance: string; openBills: number } | null> {
  const session = await requireSession();
  if (!can(session, refund ? "payment.refund" : "payment.pay_contact_due")) return null;
  const db = await getDb(); const bid = session.business!.id;
  const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
  if (!c) return null;
  if (refund) return { balance: (await heldForContact(db, bid, contactId, "customer")).toFixed(2), openBills: 0 };
  const side = direction === "in" ? "customer" : "supplier";
  const [l, [open]] = await Promise.all([
    contactLedger(db, contactId, side),
    db.select({ n: sql<number>`count(*)::int` }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, side === "customer" ? "sale" : "purchase"),
        side === "customer" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`,
        sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)),
  ]);
  return { balance: new Decimal(l.closing).toFixed(2), openBills: open?.n ?? 0 };
}

const counterSchema = z.object({
  direction: z.enum(["in", "out"]),
  partyKind: z.enum(["contact", "expense", "staff"]),
  /** Staff only: salary and daily wage are paid expenses for that person (Salaries & wages); advance is money ahead of salary. */
  staffMode: z.enum(["salary", "wage", "advance"]).nullable().default(null),
  partyId: z.coerce.number().int().positive("Pick who"),
  amount: z.coerce.number({ message: "Enter the amount" }).positive("Enter the amount"),
  paymentMethodId: z.coerce.number({ message: "Pick how" }).int().positive("Pick how"),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  locationId: z.coerce.number().int().positive(),
  note: z.string().trim().max(300).nullable().default(null),
});

/** Post it: a one-row receipt / payment voucher dated today on the business clock. */
export const counterPayment = action({
  schema: counterSchema, permission: "payment.create",
  run: async (input, session) => {
    if (input.partyKind !== "contact" && input.direction !== "out") throw new AppError("Expenses and salary are paid, not received");
    if (input.partyKind === "staff" && !input.staffMode) throw new AppError("Pick salary, daily wage or advance");
    const db = await getDb();
    // a customer on Pay is a refund of their advance; a supplier (or "both") on Pay and anyone on Receive settles dues
    const refund = input.partyKind === "contact" && input.direction === "out"
      && (await db.select({ kind: s.contacts.kind }).from(s.contacts).where(and(eq(s.contacts.id, input.partyId), eq(s.contacts.businessId, session.business!.id))))[0]?.kind === "customer";
    const mode = refund ? "refund" : input.partyKind === "contact" ? "dues" : input.partyKind === "expense" ? "expense" : input.staffMode === "advance" ? "staff_advance" : "salary";
    const narration = input.staffMode === "wage" ? ["Daily wage", input.note].filter(Boolean).join(" · ") : input.note;
    const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
    const res = await db.transaction((tx) => postMoneyVoucherTx(tx, session, {
      direction: input.direction, date: today, locationId: input.locationId, note: null,
      rows: [{ partyKind: input.partyKind, partyId: input.partyId, mode, amount: input.amount, paymentMethodId: input.paymentMethodId, accountId: input.accountId, referenceNo: null, narration }],
    })).catch((e) => {
      // one row only: drop the Money window's "Row 1: " prefix
      if (e instanceof AppError) throw new AppError(e.message.replace(/^Row 1: /, ""), "amount");
      throw e;
    });
    revalidatePath("/money"); revalidatePath("/expenses"); revalidatePath("/contacts", "layout"); revalidatePath("/register");
    return res;
  },
});
