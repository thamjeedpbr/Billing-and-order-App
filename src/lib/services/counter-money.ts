"use server";
import { revalidatePath } from "next/cache";
import { and, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, canPayDues, requireSession } from "@/lib/auth/session";
import { localDate } from "@/lib/reports/range";
import { postMoneyVoucherTx } from "./money-post";
import { contactLedger } from "./ledger";
import { heldForContact } from "./settle-post";
import { createCreditExpenseTx } from "./expense-credit";
import { balanceSql } from "./contact-insights";
import { moneyAmount } from "@/lib/money-input";
import { payLinesOf, splitField } from "@/lib/payments/split";

/**
 * The counter's Receive money / Pay money sheet (Simple POS › More): one person, one amount, one way of paying.
 * Same postings as the Money window (a receipt / payment voucher through postMoneyVoucherTx) — so it lands in the
 * cash register, the ledgers and statements exactly like a voucher typed in the back office.
 */

/** `refund`: a customer on Pay money — the money given is their advance handed back (needs payment.refund). */
export type CounterParty = { kind: "contact" | "expense" | "staff"; id: number; name: string; sub: string | null; refund?: boolean;
  /** contacts: what they owe us (Receive) / we owe them (Pay) — negative = paid ahead; for a refund row, minus the advance held */
  due?: string;
  /** contacts: days since their oldest unpaid bill */
  days?: number | null };

/**
 * Which list the Simple POS money sheet shows. Receive: `owes` (customers who owe, most first) or `all`. Pay:
 * `supplier` (most owed first), `staff`, or `refund` (customers with an advance held). Expenses are not here: they
 * go through Add expense.
 */
export type PartyGroup = "owes" | "all" | "supplier" | "staff" | "refund";

/**
 * Who can be picked: customers on Receive; on Pay, suppliers, staff (with expense.create) and customers whose advance
 * is given back (payment.refund). `group` picks one list (see PartyGroup); without it every group is searched.
 */
export async function counterParties(q: string, direction: "in" | "out", group?: PartyGroup): Promise<CounterParty[]> {
  const session = await requireSession();
  if (!can(session, "payment.create")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const want = (g: PartyGroup) => !group || group === g;
  const receive = direction === "in";
  const contactsOk = canPayDues(session, direction) && (receive ? want("owes") || want("all") : want("supplier"));
  const staffOk = !receive && can(session, "expense.create") && want("staff");
  const refundOk = !receive && can(session, "payment.refund") && want("refund");
  const kinds = receive ? ["customer", "both"] : ["supplier", "both"];
  const b = balanceSql(receive ? "customer" : "supplier");
  const owesOnly = receive && group === "owes" && !has;
  const n = has ? 30 : 40;
  const found = (t: typeof s.contacts) => or(ilike(t.displayName, term), ilike(t.mobile, term), ilike(t.code, term));
  const [contacts, refundees, staff] = await Promise.all([
    // the customer-group join is there on purpose: it makes drizzle qualify every column, which balanceSql's sub-queries need (see duesParties)
    contactsOk ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, balance: b.balance, oldestOpen: b.oldestOpen }).from(s.contacts)
      .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false),
        inArray(s.contacts.kind, kinds), has ? found(s.contacts) : undefined, owesOnly ? sql`${b.balance} > 0.005` : undefined))
      // who owes (or is owed) most first, except "All customers", which is by name
      .orderBy(...(group === "all" ? [s.contacts.displayName] : [sql`${b.balance} desc`, s.contacts.displayName])).limit(n) : [],
    refundOk ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, balance: balanceSql("customer").balance }).from(s.contacts)
      .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), eq(s.contacts.kind, "customer"),
        has ? found(s.contacts) : undefined,
        // the Refunds list: only customers we hold money for (a negative balance is money paid ahead)
        group === "refund" && !has ? sql`${balanceSql("customer").balance} < -0.005` : undefined))
      .orderBy(s.contacts.displayName).limit(has ? 20 : group ? n : 8) : [],
    // salary, daily wage or an advance to a staff member — the Money window's Staff rows
    staffOk ? db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined))
      .orderBy(s.users.firstName).limit(has ? 20 : n) : [],
  ]);
  const now = Date.now();
  return [
    ...contacts.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: c.mobile, due: new Decimal(c.balance ?? 0).toFixed(2),
      days: c.oldestOpen ? Math.max(0, Math.floor((now - new Date(c.oldestOpen).getTime()) / 86_400_000)) : null })),
    ...refundees.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: c.mobile, refund: true, due: new Decimal(c.balance ?? 0).toFixed(2) })),
    ...staff.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: u.username })),
  ];
}

/**
 * What a contact owes us (Receive) or we owe them (Pay): the statement's closing balance, plus how many bills are open.
 * `refund` (a customer on Pay): `balance` is the advance we hold for them — the most that can be given back.
 */
export async function counterBalance(contactId: number, direction: "in" | "out", refund = false): Promise<{ balance: string; openBills: number } | null> {
  const session = await requireSession();
  if (refund ? !can(session, "payment.refund") : !canPayDues(session, direction)) return null;
  const db = await getDb(); const bid = session.business!.id;
  const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
  if (!c) return null;
  if (refund) return { balance: (await heldForContact(db, bid, contactId, "customer")).toFixed(2), openBills: 0 };
  const side = direction === "in" ? "customer" : "supplier";
  const [l, [open]] = await Promise.all([
    contactLedger(db, contactId, side, { page: { last: 1 } }), // only the closing balance
    db.select({ n: sql<number>`count(*)::int` }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, side === "customer" ? "sale" : "purchase"),
        side === "customer" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`,
        sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)),
  ]);
  return { balance: new Decimal(l.closing).toFixed(2), openBills: open?.n ?? 0 };
}

const clientKey = z.string().trim().max(64).nullable().optional(); // review M2: one key per entry, a retry posts it once
const counterSchema = z.object({
  clientKey,
  direction: z.enum(["in", "out"]),
  partyKind: z.enum(["contact", "expense", "staff"]),
  /** Staff only: salary and daily wage are paid expenses for that person (Salaries & wages); advance is money ahead of salary. */
  staffMode: z.enum(["salary", "wage", "advance"]).nullable().default(null),
  partyId: z.coerce.number().int().positive("Pick who"),
  amount: moneyAmount("Enter the amount", "Enter the amount"),
  paymentMethodId: z.coerce.number({ message: "Pick how" }).int().positive("Pick how"),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  /** Multi-pay: several methods adding up to `amount`, in place of the one above */
  split: splitField,
  locationId: z.coerce.number().int().positive(),
  note: z.string().trim().max(300).nullable().default(null),
  /** UTR, cheque or slip number (the office Receive / Make payment screens). */
  referenceNo: z.string().trim().max(60).nullable().default(null),
  /** An expense head only (Add expense): optionally who it was paid to (any contact) or which staff member it was for. */
  payeeKind: z.enum(["contact", "staff"]).nullable().default(null),
  payeeId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()).default(null),
});

/**
 * Post it: a receipt / payment voucher dated today on the business clock. One row — or, paid with several methods, a row
 * per method (an expense or a salary stays one row, so it is one expense with several payments).
 */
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
    const pays = payLinesOf(input.split, input.amount, { paymentMethodId: input.paymentMethodId, accountId: input.accountId, referenceNo: input.referenceNo });
    const whole = mode === "expense" || mode === "salary";
    const res = await db.transaction((tx) => postMoneyVoucherTx(tx, session, {
      direction: input.direction, date: today, locationId: input.locationId, note: null, clientKey: input.clientKey,
      rows: (whole ? [{ ...pays[0]!, amount: input.amount, split: input.split }] : pays).map((p) => ({ ...p, partyKind: input.partyKind, partyId: input.partyId, mode, narration,
        payeeContactId: input.partyKind === "expense" && input.payeeKind === "contact" ? input.payeeId : null,
        forUserId: input.partyKind === "expense" && input.payeeKind === "staff" ? input.payeeId : null })),
    })).catch((e) => {
      // one entry here: drop the Money window's "Row 1: " prefix
      if (e instanceof AppError) throw new AppError(e.message.replace(/^Row \d+: /, ""), "amount");
      throw e;
    });
    revalidatePath("/money"); revalidatePath("/expenses"); revalidatePath("/contacts", "layout"); revalidatePath("/register");
    return res;
  },
});

/**
 * Simple POS › More › Add expense: every active expense head as a tile, most used in the last 90 days first.
 * `today` is what was spent today (all heads, this location) — shown on the sheet so the cashier sees the running total.
 */
export type ExpenseHead = { id: number; name: string; /** times used in the last 90 days */ used: number; /** spent on it today at this shop */ today: string };
export async function counterExpenseHeads(locationId: number): Promise<{ heads: ExpenseHead[]; today: string }> {
  const session = await requireSession();
  if (!can(session, "payment.create") || !can(session, "expense.create")) return { heads: [], today: "0" };
  const db = await getDb(); const bid = session.business!.id;
  const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const used = sql<number>`(select count(*)::int from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status <> 'cancelled'
    and d.expense_category_id = ${s.expenseCategories.id} and d.doc_date > now() - interval '90 days')`;
  const [heads, [spent]] = await Promise.all([
    db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name, used,
      today: sql<string>`(select coalesce(sum(d.grand_total), 0)::numeric(18,2)::text from documents d where d.business_id = ${bid} and d.type = 'expense'
        and d.status in ('final', 'approved') and d.expense_category_id = ${s.expenseCategories.id} and d.location_id = ${locationId}
        and (d.doc_date at time zone ${tz})::date = ${today}::date)` }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true)))
      .orderBy(sql`${s.expenseCategories.isFavourite} desc`, sql`${used} desc`, s.expenseCategories.name).limit(60),
    db.select({ v: sql<string>`coalesce(sum(${s.documents.grandTotal}), 0)::text` }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), isNull(s.documents.assetLedgerId), sql`${s.documents.status} in ('final', 'approved')`,
        eq(s.documents.locationId, locationId), sql`(${s.documents.docDate} at time zone ${tz})::date = ${today}::date`)),
  ]);
  return { heads: heads.map((h) => ({ ...h, used: Number(h.used ?? 0), today: h.today ?? "0" })), today: spent?.v ?? "0" };
}

/** Add expense › "+ New": a new expense head by name (an existing one with the same name is reused, not doubled). */
export const counterAddExpenseHead = action({
  schema: z.object({ name: z.string().trim().min(1, "Enter the name").max(80) }),
  permission: "expense.categories.manage",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [hit] = await db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name, active: s.expenseCategories.isActive }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), sql`lower(${s.expenseCategories.name}) = lower(${input.name})`));
    if (hit) {
      if (!hit.active) await db.update(s.expenseCategories).set({ isActive: true }).where(eq(s.expenseCategories.id, hit.id));
      return { id: hit.id, name: hit.name };
    }
    // a kind added from Add expense is one the shop uses: it gets a button
    const [row] = await db.insert(s.expenseCategories).values({ businessId: bid, name: input.name, isFavourite: true }).returning({ id: s.expenseCategories.id, name: s.expenseCategories.name });
    revalidatePath("/settings/expense-categories");
    return row!;
  },
});

/** Add expense › star: show this kind as a button (or move it back under "More kinds"). */
export const setExpenseHeadFavourite = action({
  schema: z.object({ id: z.number().int().positive(), on: z.boolean() }),
  permission: "expense.categories.manage",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [row] = await db.update(s.expenseCategories).set({ isFavourite: input.on })
      .where(and(eq(s.expenseCategories.businessId, bid), eq(s.expenseCategories.id, input.id), isNull(s.expenseCategories.deletedAt)))
      .returning({ id: s.expenseCategories.id });
    if (!row) throw new AppError("That kind of expense is no longer there.");
    revalidatePath("/settings/expense-categories"); revalidatePath("/expenses/new");
    return { id: row.id, on: input.on };
  },
});

/**
 * Add expense › Who: who a paid expense went to / was for (any contact or staff member, optional), or — `credit` — whose
 * account it goes on (contacts then need payment.pay_contact_due, as on Pay money). `side` says how their balance moves: a supplier / staff member is owed more, a customer owes less.
 * `type` is the picker's tab: everyone, or only customers / suppliers (a "customer & supplier" contact is in both) / staff.
 */
export type CounterPartyType = "all" | "customer" | "supplier" | "staff";
export type CounterCreditParty = { kind: "contact" | "staff"; id: number; name: string; sub: string | null; side: "customer" | "supplier" | "staff" };
export async function counterCreditParties(q: string, credit = true, type: CounterPartyType = "all"): Promise<CounterCreditParty[]> {
  const session = await requireSession();
  if (!can(session, "expense.create")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const one = type !== "all";
  const kinds = type === "customer" ? ["customer", "both"] : type === "supplier" ? ["supplier", "both"] : null;
  const [contacts, staff] = await Promise.all([
    // just naming who a paid expense went to moves no balance (as on the expense form); putting it on their account does
    type !== "staff" && (!credit || can(session, "payment.pay_contact_due")) ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, kind: s.contacts.kind }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false),
        kinds ? inArray(s.contacts.kind, kinds) : undefined,
        has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
      .orderBy(s.contacts.displayName).limit(one ? 40 : has ? 25 : 15) : [],
    type !== "all" && type !== "staff" ? [] : db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined))
      .orderBy(s.users.firstName).limit(one ? 40 : has ? 20 : 8),
  ]);
  const KIND: Record<string, string> = { customer: "Customer", supplier: "Supplier", both: "Customer & supplier" };
  return [
    ...contacts.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: [KIND[c.kind] ?? null, c.mobile].filter(Boolean).join(" · ") || null, side: c.kind === "customer" ? "customer" as const : "supplier" as const })),
    ...staff.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: u.username, side: "staff" as const })),
  ];
}

/** Add expense › Credit › Save: the expense goes on the picked person's account, dated today on the business clock. */
export const counterCreditExpense = action({
  schema: z.object({
    expenseCategoryId: z.coerce.number({ message: "Pick what it was for" }).int().positive("Pick what it was for"),
    partyKind: z.enum(["contact", "staff"]),
    partyId: z.coerce.number({ message: "Pick whose account" }).int().positive("Pick whose account"),
    amount: moneyAmount("Enter the amount", "Enter the amount"),
    locationId: z.coerce.number().int().positive(),
    note: z.string().trim().max(300).nullable().default(null),
  }),
  permission: "expense.create",
  run: async (input, session) => {
    if (input.partyKind === "contact" && !can(session, "payment.pay_contact_due")) throw new AppError("You need permission: payment.pay_contact_due");
    const db = await getDb();
    const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
    const res = await db.transaction((tx) => createCreditExpenseTx(tx, session, {
      expenseCategoryId: input.expenseCategoryId, locationId: input.locationId, docDate: today, amount: input.amount, notes: input.note,
      party: { kind: input.partyKind, id: input.partyId },
    }));
    revalidatePath("/expenses"); revalidatePath("/contacts", "layout"); revalidatePath("/accounts", "layout");
    return { ...res, total: new Decimal(input.amount).toFixed(2) };
  },
});

// ---------- office Receive payment / Make payment (docs/mockups/simple-everyday.html, mock-ups 2 and 3) ----------

export type DuesParty = { id: number; name: string; mobile: string | null; /** what they owe us (Receive) or we owe them (Pay); negative = money held ahead */ balance: string; /** days since the oldest unpaid bill */ days: number | null };

/**
 * Who to take money from (customers) or pay (suppliers), with what is owed: the ones owing most first, so the person
 * the user is looking for is usually already on screen. A search looks at name, mobile and code.
 */
export async function duesParties(q: string, direction: "in" | "out"): Promise<DuesParty[]> {
  const session = await requireSession();
  if (!can(session, "payment.create") || !canPayDues(session, direction)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const b = balanceSql(direction === "in" ? "customer" : "supplier");
  // The join is there on purpose: with a single table drizzle writes bare column names, and the balance sub-queries'
  // `d.contact_id = contacts.id` would then read `d.contact_id = id` (the bill's own id). A join makes every column qualified.
  const rows = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, balance: b.balance, oldestOpen: b.oldestOpen }).from(s.contacts)
    .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false),
      inArray(s.contacts.kind, direction === "in" ? ["customer", "both"] : ["supplier", "both"]),
      has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
    .orderBy(sql`${b.balance} desc`, s.contacts.displayName).limit(has ? 20 : 12);
  const now = Date.now();
  return rows.map((r) => ({ id: r.id, name: r.name, mobile: r.mobile, balance: new Decimal(r.balance ?? 0).toFixed(2),
    days: r.oldestOpen ? Math.max(0, Math.floor((now - new Date(r.oldestOpen).getTime()) / 86_400_000)) : null }));
}

export type OpenBill = { id: number; docNo: string | null; date: Date; due: string };

/** A contact's unpaid bills (Receive) or unpaid purchases (Pay), oldest first: the order a payment clears them in. */
export async function openBillsOf(contactId: number, direction: "in" | "out"): Promise<{ bills: OpenBill[]; more: number }> {
  const session = await requireSession();
  if (!can(session, "payment.create") || !canPayDues(session, direction)) return { bills: [], more: 0 };
  const db = await getDb(); const bid = session.business!.id;
  const LIMIT = 6;
  const rows = await db.select({ id: s.documents.id, docNo: s.documents.docNo, date: s.documents.docDate, due: sql<string>`(${s.documents.grandTotal} - ${s.documents.paidTotal})::numeric(18,2)::text` })
    .from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, direction === "in" ? "sale" : "purchase"),
      direction === "in" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`,
      sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`))
    .orderBy(s.documents.docDate, s.documents.id).limit(LIMIT + 1);
  if (rows.length <= LIMIT) return { bills: rows, more: 0 };
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, direction === "in" ? "sale" : "purchase"),
      direction === "in" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`,
      sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`));
  return { bills: rows.slice(0, LIMIT), more: Math.max(0, (n?.n ?? LIMIT) - LIMIT) };
}

/**
 * Make payment › Move money: cash to bank, bank to cash, or between any two open accounts. A payment voucher with one
 * transfer row (money-post.ts), dated today; needs account.transfer. The way of paying is only a label on the entry,
 * so it is chosen here: the one that normally pays out of the "from" account, else a bank one, else the first.
 */
export const counterTransfer = action({
  schema: z.object({
    fromAccountId: z.coerce.number({ message: "Pick where the money leaves" }).int().positive("Pick where the money leaves"),
    toAccountId: z.coerce.number({ message: "Pick where the money goes" }).int().positive("Pick where the money goes"),
    amount: moneyAmount("Enter the amount", "Enter the amount"),
    locationId: z.coerce.number().int().positive(),
    note: z.string().trim().max(300).nullable().default(null),
    clientKey,
  }),
  permission: "payment.create",
  run: async (input, session) => {
    if (!can(session, "account.transfer")) throw new AppError("You are not allowed to move money between accounts");
    if (input.fromAccountId === input.toAccountId) throw new AppError("Pick two different accounts", "toAccountId");
    const db = await getDb(); const bid = session.business!.id;
    const methods = await db.select({ id: s.paymentMethods.id, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder);
    const money = methods.filter((m) => m.kind !== "credit");
    const method = money.find((m) => m.defaultAccountId === input.fromAccountId) ?? money.find((m) => m.kind === "bank" || m.kind === "bank_transfer") ?? money[0];
    if (!method) throw new AppError("Add a way of paying under Settings first");
    const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
    const res = await db.transaction((tx) => postMoneyVoucherTx(tx, session, {
      direction: "out", date: today, locationId: input.locationId, note: null, clientKey: input.clientKey,
      rows: [{ partyKind: "account", partyId: input.toAccountId, mode: "transfer", amount: input.amount, paymentMethodId: method.id, accountId: input.fromAccountId, referenceNo: null, narration: input.note }],
    })).catch((e) => { if (e instanceof AppError) throw new AppError(e.message.replace(/^Row 1: /, ""), "amount"); throw e; });
    revalidatePath("/money"); revalidatePath("/payments", "layout"); revalidatePath("/register");
    return res;
  },
});

// ---------- Make payment: one search over everything that can be paid (docs/mockups/make-payment-one-screen.html) ----------

export type PayScope = "all" | "supplier" | "staff" | "refund" | "expense";
export type UnpaidExpense = { id: number; docNo: string | null; head: string | null; to: string | null; date: Date; due: string; note: string | null };
export type AdvanceParty = { id: number; name: string; mobile: string | null; /** advance held for them: the most that can be given back */ held: string };
export type PayFinder = { suppliers: DuesParty[]; staff: CounterParty[]; unpaid: UnpaidExpense[]; advances: AdvanceParty[]; heads: Array<{ id: number; name: string }> };

/**
 * What the Make payment search finds, by group: suppliers (with what is owed), staff, expenses saved as not paid,
 * customers with an advance held, and expense heads (to record a new expense). `scope` is the tile picked (all = none).
 * Each group needs the permission its payment needs. An empty search on "all" is the "Waiting to be paid" list:
 * the suppliers owed most and the unpaid expenses.
 */
export async function payFinder(q: string, scope: PayScope = "all"): Promise<PayFinder> {
  const session = await requireSession();
  const none: PayFinder = { suppliers: [], staff: [], unpaid: [], advances: [], heads: [] };
  if (!can(session, "payment.create")) return none;
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const want = (g: PayScope) => scope === "all" || scope === g;
  const waiting = scope === "all" && !has;
  const n = has ? 20 : scope === "all" ? 5 : 12;

  const suppliers = want("supplier") && canPayDues(session, "out")
    ? duesParties(q, "out").then((r) => (waiting ? r.filter((p) => Number(p.balance) > 0.005) : r).slice(0, n)) : Promise.resolve([]);

  const staff = want("staff") && !waiting && can(session, "expense.create")
    ? db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined))
      .orderBy(s.users.firstName).limit(n) : Promise.resolve([]);

  // saved as "not paid yet" (an expense put on someone's account is settled through that account, so it is left out);
  // own-only / branch-restricted staff see their own, as on the Expenses list
  const unpaid = (want("expense") || scope === "all") && can(session, "expense.pay")
    ? db.select({ id: s.documents.id, docNo: s.documents.docNo, head: sql<string | null>`coalesce(${s.expenseCategories.name}, (select al.name from ledgers al where al.id = ${s.documents.assetLedgerId}))`, date: s.documents.docDate, note: s.documents.notes,
        due: sql<string>`(${s.documents.grandTotal} - ${s.documents.paidTotal})::numeric(18,2)::text`,
        to: sql<string | null>`coalesce(${s.contacts.displayName}, (select trim(u.first_name || ' ' || coalesce(u.last_name, '')) from users u where u.id = ${s.documents.expenseForUserId}))` })
      .from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), eq(s.documents.status, "final"),
        sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`, sql`${s.documents.meta}->>'onCredit' is null`,
        can(session, "expense.view_all") ? undefined : eq(s.documents.createdBy, session.user.id),
        can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]),
        has ? or(ilike(s.documents.docNo, term), ilike(s.documents.notes, term), ilike(s.documents.referenceNo, term), ilike(s.expenseCategories.name, term), ilike(s.contacts.displayName, term), sql`exists (select 1 from ledgers al where al.id = ${s.documents.assetLedgerId} and al.name ilike ${term})`) : undefined))
      .orderBy(s.documents.docDate, s.documents.id).limit(n) : Promise.resolve([]);

  // the advance held for a customer: what heldForContact (settle-post.ts) gives back on a refund, for every customer at once
  const held = sql<string>`(
      coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
        where p.business_id = ${bid} and p.contact_id = ${s.contacts.id} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = 'in' and not p.is_refund), 0)
    - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
        where p.business_id = ${bid} and p.contact_id = ${s.contacts.id} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = 'out' and p.is_refund), 0)
    + coalesce((select sum(grand_total - paid_total) from documents
        where business_id = ${bid} and contact_id = ${s.contacts.id} and type = 'sale_return' and status = 'final'), 0))`;
  const advances = want("refund") && !waiting && can(session, "payment.refund")
    ? db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, held }).from(s.contacts)
      // the join makes drizzle qualify every column, which the sub-queries need (see duesParties)
      .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), eq(s.contacts.kind, "customer"),
        sql`${held} > 0.005`,
        has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
      .orderBy(sql`${held} desc`, s.contacts.displayName).limit(n) : Promise.resolve([]);

  // expense heads, the ones used most in the last 90 days first (as on Simple POS › Add expense)
  const used = sql<number>`(select count(*)::int from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status <> 'cancelled'
    and d.expense_category_id = ${s.expenseCategories.id} and d.doc_date > now() - interval '90 days')`;
  const heads = (scope === "expense" || (scope === "all" && has)) && can(session, "expense.create") && can(session, "expense.pay")
    ? db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true), has ? ilike(s.expenseCategories.name, term) : undefined))
      .orderBy(sql`${used} desc`, s.expenseCategories.name).limit(scope === "expense" ? 60 : 6) : Promise.resolve([]);

  const [sup, st, un, adv, hd] = await Promise.all([suppliers, staff, unpaid, advances, heads]);
  return {
    suppliers: sup,
    staff: st.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: u.username })),
    unpaid: un.map((e) => ({ ...e, due: new Decimal(e.due).toFixed(2) })),
    advances: adv.map((c) => ({ id: c.id, name: c.name, mobile: c.mobile, held: new Decimal(c.held ?? 0).toFixed(2) })),
    heads: hd,
  };
}

// ---------- Make payment / Receive payment on a desktop: the side panel (docs/mockups/money-desktop-two-panel.html) ----------

export type MoneyToday = {
  /** money out (Pay) / in (Receive) today at this shop; moving money between accounts is not counted */
  total: string; count: number;
  recent: Array<{ id: number; label: string; amount: string; method: string | null; at: Date; voucher: string | null }>;
  /** what is waiting: owed to suppliers + unpaid expenses (Pay) / owed by customers (Receive); null without the permission */
  outstanding: string | null;
};

/**
 * Today's money at this shop for the desktop side panel, and the total still waiting. Payments follow the user's
 * payment.view_all / view_own; the waiting total needs what the matching list needs (payment.pay_contact_due, expense.pay).
 */
export async function moneyToday(direction: "in" | "out", locationId: number): Promise<MoneyToday> {
  const session = await requireSession();
  const empty: MoneyToday = { total: "0.00", count: 0, recent: [], outstanding: null };
  if (!can(session, "payment.create")) return empty;
  if (!can(session, "location.access_all") && !session.locationIds.includes(locationId)) return empty;
  const db = await getDb(); const bid = session.business!.id;
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const today = localDate(tz);
  const all = can(session, "payment.view_all"), own = can(session, "payment.view_own");
  const where = sql`p.business_id = ${bid} and p.deleted_at is null and p.direction = ${direction} and p.location_id = ${locationId}
    and p.transfer_id is null and (p.paid_at at time zone ${tz})::date = ${today}::date ${all ? sql`` : sql`and p.created_by = ${session.user.id}`}`;
  const seen = all || own;
  const [recent, [sum]] = seen ? await Promise.all([
    db.execute<{ id: number; label: string; amount: string; method: string | null; at: Date; voucher: string | null }>(sql`
      select p.id, p.amount::numeric(18,2)::text as amount, p.paid_at as at, m.name as method, v.doc_no as voucher,
             coalesce(c.display_name,
               (select coalesce(ec.name, al.name) from payment_allocations a join documents d on d.id = a.document_id left join expense_categories ec on ec.id = d.expense_category_id left join ledgers al on al.id = d.asset_ledger_id
                 where a.payment_id = p.id and d.type = 'expense' limit 1),
               (select trim(u.first_name || ' ' || coalesce(u.last_name, '')) from users u where p.ledger_key = 'staff:' || u.id),
               nullif(p.note, ''), 'Payment') as label
        from payments p left join contacts c on c.id = p.contact_id left join payment_methods m on m.id = p.payment_method_id left join money_vouchers v on v.id = p.voucher_id
       where ${where} order by p.paid_at desc, p.id desc limit 6`),
    db.execute<{ total: string; n: number }>(sql`select coalesce(sum(p.amount), 0)::numeric(18,2)::text as total, count(*)::int as n from payments p where ${where}`),
  ]) : [[], [{ total: "0", n: 0 }]];

  let outstanding: Decimal | null = null;
  if (canPayDues(session, direction)) {
    const b = balanceSql(direction === "in" ? "customer" : "supplier");
    // the join makes drizzle qualify every column, which balanceSql's sub-queries need (see duesParties)
    const [r] = await db.select({ v: sql<string>`coalesce(sum(greatest(${b.balance}, 0)), 0)::text` }).from(s.contacts)
      .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false),
        inArray(s.contacts.kind, direction === "in" ? ["customer", "both"] : ["supplier", "both"])));
    outstanding = new Decimal(r?.v ?? 0);
  }
  if (direction === "out" && can(session, "expense.pay")) {
    const [r] = await db.select({ v: sql<string>`coalesce(sum(${s.documents.grandTotal} - ${s.documents.paidTotal}), 0)::text` }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), eq(s.documents.status, "final"),
        sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`, sql`${s.documents.meta}->>'onCredit' is null`,
        can(session, "expense.view_all") ? undefined : eq(s.documents.createdBy, session.user.id),
        can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1])));
    outstanding = (outstanding ?? new Decimal(0)).plus(r?.v ?? 0);
  }
  return {
    total: new Decimal(sum?.total ?? 0).toFixed(2), count: Number(sum?.n ?? 0),
    recent: recent.map((p) => ({ ...p, id: Number(p.id), amount: new Decimal(p.amount).toFixed(2) })),
    outstanding: outstanding ? outstanding.toFixed(2) : null,
  };
}
