"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { shopDayOf } from "@/lib/shop-day";
import { action, AppError } from "@/lib/actions";
import { can, requireSession } from "@/lib/auth/session";
import { cancelMoneyVoucherTx, contactModes, modesFor, postMoneyVoucherTx, voucherSchema, type PartyKind, type RowMode } from "./money-post";
import { contactLedger, type LedgerRow } from "./ledger";
import { heldForContact } from "./settle-post";
import { paymentAccountStatement } from "./account-statement";
import { describeLedgers, ledgerStatement } from "./gl";
import { SYS, groupOf } from "@/lib/accounts/chart";
import { myLocationsSql, myAccountsWhere } from "@/lib/auth/locations";

/** Money window (modules/payments.md §Money window): Receive / Pay vouchers, the party picker, the side panel and statements. */

export type PartyOption = { kind: PartyKind; id: number; name: string; sub: string | null; contactKind?: string | null; modes: RowMode[] };
export type PartyGroup = { label: string; options: PartyOption[] };

/**
 * Current balance of these payment accounts (opening + money in − money out, the account statement's sum), for the Pay
 * tab's "this takes the account below zero" check before saving. Only accounts of this business are returned.
 */
export async function accountBalances(ids: number[]): Promise<Record<number, string>> {
  const session = await requireSession();
  if (!can(session, "payment.create") && !can(session, "expense.create")) return {};
  const clean = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))].slice(0, 50);
  if (!clean.length) return {};
  const db = await getDb();
  const rows = await db.execute<{ id: number; balance: string }>(sql`
    select a.id, a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p
                                                where p.account_id = a.id and p.deleted_at is null), 0) as balance
      from payment_accounts a where a.business_id = ${session.business!.id} and a.id in (${sql.join(clean.map((x) => sql`${x}`), sql`, `)})`);
  return Object.fromEntries(rows.map((r) => [Number(r.id), new Decimal(r.balance).toFixed(2)]));
}

/** Everything a row's "who" cell can be, grouped, filtered by what this user may post on this tab. */
export async function searchMoneyParties(q: string, direction: "in" | "out"): Promise<PartyGroup[]> {
  const session = await requireSession();
  if (!can(session, "payment.create") && !can(session, "expense.create")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const contactsOk = can(session, "payment.pay_contact_due") || can(session, "payment.refund");
  const expenseOk = direction === "out" && can(session, "expense.create");
  const staffOk = can(session, "expense.create") || can(session, "payment.create");
  const [contacts, cats, staff, accounts, ledgers] = await Promise.all([
    contactsOk ? db.select({ id: s.contacts.id, name: s.contacts.displayName, kind: s.contacts.kind, mobile: s.contacts.mobile, code: s.contacts.code }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false), has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
      .orderBy(sql`${s.contacts.kind} = ${direction === "in" ? "supplier" : "customer"}`, s.contacts.displayName).limit(has ? 20 : 12) : [],
    expenseOk ? db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), eq(s.expenseCategories.isActive, true), has ? ilike(s.expenseCategories.name, term) : undefined)).orderBy(s.expenseCategories.name).limit(20) : [],
    staffOk ? db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined)).orderBy(s.users.firstName).limit(20) : [],
    can(session, "account.transfer") ? db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, bank: s.paymentAccounts.bankName }).from(s.paymentAccounts)
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false), has ? ilike(s.paymentAccounts.name, term) : undefined)).orderBy(s.paymentAccounts.name).limit(20) : [],
    db.select({ id: s.ledgers.id, name: s.ledgers.name, group: s.ledgers.groupKey }).from(s.ledgers)
      .where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), has ? ilike(s.ledgers.name, term) : undefined)).orderBy(s.ledgers.name).limit(20),
  ]);
  const KIND: Record<string, string> = { customer: "Customer", supplier: "Supplier", both: "Customer & supplier" };
  const groups: PartyGroup[] = [
    { label: "Customers & suppliers", options: contacts.map((c) => ({ kind: "contact" as const, id: c.id, name: c.name, sub: [KIND[c.kind], c.mobile].filter(Boolean).join(" · "), contactKind: c.kind, modes: contactModes(session, direction, c.kind) })).filter((o) => o.modes.length) },
    { label: "Expense heads", options: cats.map((c) => ({ kind: "expense" as const, id: c.id, name: c.name, sub: "Expense", modes: modesFor("expense", direction) })) },
    { label: "Staff (salary, advances)", options: staff.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: `Staff · ${u.username}`, modes: modesFor("staff", direction) })) },
    { label: "Other ledgers (capital, loans, income…)", options: ledgers.map((l) => ({ kind: "ledger" as const, id: l.id, name: l.name, sub: groupOf(l.group)?.name ?? null, modes: modesFor("ledger", direction) })) },
    { label: "Cash & bank accounts", options: accounts.map((a) => ({ kind: "account" as const, id: a.id, name: a.name, sub: `Transfer ${direction === "out" ? "to" : "from"} this account${a.bank ? ` · ${a.bank}` : ""}`, modes: modesFor("account", direction) })) },
  ];
  return groups.filter((g) => g.options.length);
}

/** Quick-add an expense head from the grid ("+ New expense head"). */
export const createExpenseHead = action({
  schema: z.object({ name: z.string().trim().min(1, "Enter a name").max(80) }), permission: "expense.categories.manage",
  run: async ({ name }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [ex] = await db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), sql`lower(${s.expenseCategories.name}) = lower(${name})`));
    if (ex) return ex;
    const [c] = await db.insert(s.expenseCategories).values({ businessId: bid, name }).returning({ id: s.expenseCategories.id, name: s.expenseCategories.name });
    return c!;
  },
});

export type PartySnapshot = {
  title: string; sub: string | null;
  /** Signed balance for the side shown: + = they owe us (customer) / we owe them (supplier). Null for heads. */
  balance: string | null; balanceLabel: string; advance: string | null;
  openBills: Array<{ id: number; docNo: string | null; date: string; due: string }>;
  recent: Array<{ date: string; label: string; amount: string }>;
  side?: "customer" | "supplier";
};

/** The right panel for the focused row: balance, advance, open bills and the last few entries. */
export async function partySnapshot(kind: PartyKind, id: number, side: "customer" | "supplier" | null): Promise<PartySnapshot | null> {
  const session = await requireSession();
  const db = await getDb(); const bid = session.business!.id;
  if (kind === "contact") {
    if (!can(session, "contact.view_ledger") && !can(session, "payment.pay_contact_due")) return null;
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid)) });
    if (!c) return null;
    const sd = side ?? (c.kind === "supplier" ? "supplier" : "customer");
    const [l, held, open] = await Promise.all([
      contactLedger(db, id, sd, { page: { last: 6 } }), // balance + the latest entries, not the whole history
      heldForContact(db, bid, id, sd),
      db.select({ id: s.documents.id, docNo: s.documents.docNo, date: s.documents.docDate, due: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` }).from(s.documents)
        .where(and(eq(s.documents.contactId, id), eq(s.documents.type, sd === "customer" ? "sale" : "purchase"), sd === "customer" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`, sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`))
        .orderBy(s.documents.docDate).limit(8),
    ]);
    const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund", investment: "Investment", journal: "Journal" };
    return {
      title: c.displayName, sub: [c.mobile, c.kind === "both" ? `as ${sd}` : null].filter(Boolean).join(" · "), side: sd,
      balance: l.closing, balanceLabel: sd === "customer" ? "Receivable" : "Payable", advance: held.toFixed(2),
      openBills: open.map((d) => ({ id: d.id, docNo: d.docNo, date: new Date(d.date).toISOString(), due: new Decimal(d.due).toFixed(2) })),
      recent: l.rows.slice(-6).reverse().map((r) => ({ date: r.at, label: `${LABEL[r.kind] ?? r.kind}${r.ref ? ` ${r.ref}` : ""}`, amount: r.debit || (r.credit ? `-${r.credit}` : "0") })),
    };
  }
  if (kind === "ledger") {
    if (!can(session, "account.view")) return null; // a ledger's balance and entries are the books (payment.create alone only posts)
    const [l] = await db.select({ name: s.ledgers.name, group: s.ledgers.groupKey }).from(s.ledgers).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid)));
    if (!l) return null;
    const st = await ledgerStatement(session, `ledger:${id}`, {}, { last: 6 }); // balance + the latest entries, not the whole history
    const n = new Decimal(st.closing);
    return { title: l.name, sub: groupOf(l.group)?.name ?? null, balance: n.abs().toFixed(2), balanceLabel: `Balance (${n.gte(0) ? "Dr" : "Cr"})`, advance: null, openBills: [],
      recent: st.lines.slice(-6).reverse().map((x) => ({ date: x.at, label: [x.ref, x.note].filter(Boolean).join(" · "), amount: x.debit || `-${x.credit}` })) };
  }
  if (kind === "account") {
    if (!can(session, "account.view")) return null;
    const st = await paymentAccountStatement(session, id, { page: { last: 6 } }).catch(() => null); // balance + the latest entries
    if (!st) return null;
    return { title: st.account.name, sub: st.account.bankName, balance: st.closing, balanceLabel: "Balance", advance: null, openBills: [],
      recent: st.rows.slice(-6).reverse().map((r) => ({ date: r.at, label: [r.kind, r.contactName].filter(Boolean).join(" · "), amount: r.inflow || `-${r.outflow}` })) };
  }
  if (kind === "staff") {
    if (!can(session, "expense.view_all") && !can(session, "account.view")) return null; // someone's salary / advance balance
    const [u] = await db.select({ f: s.users.firstName, l: s.users.lastName, username: s.users.username }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, bid)));
    if (!u) return null;
    const st = await ledgerStatement(session, `staff:${id}`, {}, { last: 6 });
    const n = new Decimal(st.closing);
    return { title: [u.f, u.l].filter(Boolean).join(" "), sub: `Staff · ${u.username}`,
      // + = they owe us (advance given), − = we owe them (salary due); shown as a positive figure with its meaning
      balance: n.toFixed(2), balanceLabel: n.gt(0.004) ? "Advance given (they owe)" : n.lt(-0.004) ? "Salary / dues payable" : "Balance", advance: null, openBills: [],
      recent: st.lines.slice(-6).reverse().map((x) => ({ date: x.at, label: [x.ref, x.note].filter(Boolean).join(" · "), amount: x.debit || `-${x.credit}` })) };
  }
  // expense head: what was spent this month and the last entries
  if (!can(session, "expense.view_all") && !can(session, "expense.view_own")) return null;
  const own = can(session, "expense.view_all") ? undefined : eq(s.documents.createdBy, session.user.id);
  const where = and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), eq(s.documents.status, "final"), kind === "expense" ? eq(s.documents.expenseCategoryId, id) : eq(s.documents.expenseForUserId, id), own);
  const shop = shopDayOf(session.business), monthStart = shop.begins(sql`date_trunc('month', ${shop.clock(sql`now()`)})::date`); // as on the Expenses list
  const [name, [m], recent] = await Promise.all([
    kind === "expense"
      ? db.select({ name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.id, id), eq(s.expenseCategories.businessId, bid))).then((r) => r[0]?.name)
      : db.select({ f: s.users.firstName, l: s.users.lastName }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, bid))).then((r) => (r[0] ? [r[0].f, r[0].l].filter(Boolean).join(" ") : undefined)),
    db.select({ total: sql<string>`coalesce(sum(${s.documents.grandTotal}) filter (where ${s.documents.docDate} >= ${monthStart}), 0)` }).from(s.documents).where(where),
    db.select({ at: s.documents.docDate, docNo: s.documents.docNo, total: s.documents.grandTotal, cat: s.expenseCategories.name, notes: s.documents.notes }).from(s.documents)
      .leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).where(where).orderBy(desc(s.documents.docDate)).limit(6),
  ]);
  if (!name) return null;
  return { title: name, sub: "Expense head", balance: new Decimal(m?.total ?? 0).toFixed(2), balanceLabel: "Paid this month", advance: null, openBills: [],
    recent: recent.map((r) => ({ date: new Date(r.at).toISOString(), label: [r.docNo, r.notes].filter(Boolean).join(" · "), amount: new Decimal(r.total).toFixed(2) })) };
}

export const postMoneyVoucher = action({
  schema: voucherSchema, permission: "payment.create",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => postMoneyVoucherTx(tx, session, input));
    revalidatePath("/money"); revalidatePath("/expenses"); revalidatePath("/contacts", "layout");
    return res;
  },
});

export const cancelMoneyVoucher = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().min(3, "Say why it is cancelled").max(300) }), permission: "payment.delete",
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => cancelMoneyVoucherTx(tx, session, id, reason));
    revalidatePath("/money"); revalidatePath("/expenses"); revalidatePath("/contacts", "layout");
    return res;
  },
});

export type VoucherEntry = { voucherId: number; docNo: string; cancelled: boolean; paymentId: number; at: string; party: string; what: string; method: string; account: string | null; amount: string; ref: string | null; note: string | null };

/** Entries posted through the Money window on one day (newest first) — the list under the grid. */
export async function voucherEntries(direction: "in" | "out", date: string): Promise<VoucherEntry[]> {
  const session = await requireSession();
  if (!can(session, "payment.view_all") && !can(session, "payment.view_own") && !can(session, "payment.create")) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const db = await getDb(); const bid = session.business!.id; const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const own = can(session, "payment.view_all") ? sql`true` : sql`v.created_by = ${session.user.id}`;
  const rows = await db.execute<{ voucher_id: number; doc_no: string; cancelled: boolean; payment_id: number; paid_at: string; party: string | null; what: string; method: string; account: string | null; amount: string; ref: string | null; note: string | null }>(sql`
    select v.id as voucher_id, v.doc_no, v.cancelled_at is not null as cancelled, p.id as payment_id, p.paid_at,
      coalesce(c.display_name, ed.party, (select l.name from ledgers l where 'ledger:' || l.id = p.ledger_key),
        (select trim(u.first_name || ' ' || coalesce(u.last_name, '')) from users u where 'staff:' || u.id = p.ledger_key),
        case when p.transfer_id is not null then (select (case when p2.direction = 'in' then 'To ' else 'From ' end) || a2.name from payments p2 join payment_accounts a2 on a2.id = p2.account_id
                                                   where p2.transfer_id = p.transfer_id and p2.id <> p.id limit 1) end,
        case when v.reason = 'branch' then (select 'To ' || a3.name from payment_accounts a3 where a3.id = v.to_account_id) when v.reason = 'adjust' then acc.name end) as party,
      case when v.reason = 'adjust' then 'Adjustment' when v.reason = 'share' then 'Profit share' when v.reason = 'branch' and v.confirmed_at is null and v.cancelled_at is null then 'Transfer, on the way' when p.transfer_id is not null then 'Transfer' when p.ledger_key like 'staff:%' then (case when p.direction = 'out' then 'Salary / advance paid' else 'Advance returned' end) when p.ledger_key is not null then 'Ledger'
           when ed.party is not null then ed.what
           -- an expense on the voucher cancelled later: its money came back by a refund (review M4)
           when exists (select 1 from payments r where r.refund_of_payment_id = p.id and r.deleted_at is null) then 'Given back'
           when p.is_refund then 'Refund'
           when p.opening_amount > 0 then 'Opening balance'
           when exists (select 1 from payment_allocations pa where pa.payment_id = p.id) then 'Against bills'
           -- cancelling drops the bill links, so what it paid can't be told any more — don't call it an advance
           when v.cancelled_at is not null then 'Cancelled'
           else 'Advance' end as what,
      pm.name as method, acc.name as account, p.amount, p.reference_no as ref, coalesce(ed.notes, p.note) as note
    from money_vouchers v
    join payments p on p.voucher_id = v.id and (p.transfer_id is null or p.direction = v.direction) -- a transfer lists once: the leg that runs in the voucher's direction
    join payment_methods pm on pm.id = p.payment_method_id
    left join payment_accounts acc on acc.id = p.account_id
    left join contacts c on c.id = p.contact_id
    left join lateral (select coalesce(trim(u.first_name || ' ' || coalesce(u.last_name, '')), ec.name, al.name) as party,
                              case when d.expense_for_user_id is not null then ec.name when d.asset_ledger_id is not null then 'Asset' else 'Expense' end as what, d.notes
                         from payment_allocations pa join documents d on d.id = pa.document_id and d.type = 'expense'
                         left join expense_categories ec on ec.id = d.expense_category_id left join users u on u.id = d.expense_for_user_id left join ledgers al on al.id = d.asset_ledger_id
                        where pa.payment_id = p.id limit 1) ed on true
    where v.business_id = ${bid} and v.direction = ${direction} and (v.voucher_date at time zone ${tz})::date = ${date}::date and ${own} and ${myLocationsSql(session, "v.location_id")}
      and (p.deleted_at is null or v.cancelled_at is not null)
    order by v.id desc, p.id`);
  return rows.map((r) => ({ voucherId: Number(r.voucher_id), docNo: r.doc_no, cancelled: r.cancelled, paymentId: Number(r.payment_id), at: new Date(r.paid_at).toISOString(), party: r.party ?? "—", what: r.what, method: r.method, account: r.account, amount: new Decimal(r.amount).toFixed(2), ref: r.ref, note: r.note }));
}

// ------------------------------------------------------------------ statements (Statement button / modal)

export type StatementKind = "customer" | "supplier" | "expense" | "staff" | "account" | "ledger";
export type StatementRow = { at: string; ref: string | null; href: string | null; particulars: string; debit: string; credit: string; balance: string };
export type PartyStatement = {
  kind: StatementKind; id: number; title: string; sub: string | null; from: string | null; to: string | null;
  debitLabel: string; creditLabel: string; balanceLabel: string;
  opening: string; closing: string; totalDebit: string; totalCredit: string;
  /** one page of entries (all of them with `all`); totals above are always the whole period's */
  rows: StatementRow[]; total: number; page: number; pageSize: number;
  /** customers / suppliers page from the latest entry back (their grid shows newest first); the rest from the oldest */
  newestFirst: boolean;
  /** Contacts keep their bill-wise rows so the existing statement grid + PDF export can render them. */
  ledger?: { rows: LedgerRow[]; opening: string; closing: string; side: "customer" | "supplier" };
};

export type StatementOption = { kind: StatementKind; id: number; name: string; sub: string | null; /** kind "ledger": the ledger key */ key?: string };

/** Statement picker: one search over every kind of party the user may see a statement for. */
export async function searchStatementParties(q: string): Promise<Array<{ label: string; options: StatementOption[] }>> {
  const session = await requireSession();
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const lim = has ? 15 : 8;
  const [contacts, cats, staff, accounts, chart] = await Promise.all([
    can(session, "contact.view_ledger") ? db.select({ id: s.contacts.id, name: s.contacts.displayName, kind: s.contacts.kind, mobile: s.contacts.mobile }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false), has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined)).orderBy(s.contacts.displayName).limit(lim * 2) : [],
    can(session, "expense.view_all") ? db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), has ? ilike(s.expenseCategories.name, term) : undefined)).orderBy(s.expenseCategories.name).limit(lim) : [],
    can(session, "expense.view_all") ? db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined)).orderBy(s.users.firstName).limit(lim) : [],
    can(session, "account.view") ? db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, bank: s.paymentAccounts.bankName }).from(s.paymentAccounts)
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), has ? ilike(s.paymentAccounts.name, term) : undefined)).orderBy(s.paymentAccounts.name).limit(lim) : [],
    can(session, "account.view") ? db.select({ id: s.ledgers.id, name: s.ledgers.name, group: s.ledgers.groupKey }).from(s.ledgers)
      .where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), has ? ilike(s.ledgers.name, term) : undefined)).orderBy(s.ledgers.name).limit(lim) : [],
  ]);
  const lc = q.trim().toLowerCase();
  const ledgerOpts: StatementOption[] = can(session, "account.view") ? [
    ...chart.map((l) => ({ kind: "ledger" as const, id: 0, key: `ledger:${l.id}`, name: l.name, sub: groupOf(l.group)?.name ?? null })),
    ...Object.entries(SYS).filter(([, v]) => !has || v.name.toLowerCase().includes(lc)).map(([k, v]) => ({ kind: "ledger" as const, id: 0, key: `sys:${k}`, name: v.name, sub: groupOf(v.group)?.name ?? null })),
  ].slice(0, lim * 2) : [];
  const cust = contacts.filter((c) => c.kind !== "supplier").map((c) => ({ kind: "customer" as const, id: c.id, name: c.name, sub: c.mobile }));
  const supp = contacts.filter((c) => c.kind !== "customer").map((c) => ({ kind: "supplier" as const, id: c.id, name: c.name, sub: c.mobile }));
  return [
    { label: "Customers", options: cust.slice(0, lim) },
    { label: "Suppliers", options: supp.slice(0, lim) },
    { label: "Expense heads", options: cats.map((c) => ({ kind: "expense" as const, id: c.id, name: c.name, sub: null })) },
    { label: "Staff (salary & advances)", options: staff.map((u) => ({ kind: "staff" as const, id: u.id, name: [u.first, u.last].filter(Boolean).join(" "), sub: null })) },
    { label: "Cash & bank accounts", options: accounts.map((a) => ({ kind: "account" as const, id: a.id, name: a.name, sub: a.bank })) },
    { label: "Ledgers (capital, sales, discounts…)", options: ledgerOpts },
  ].filter((g) => g.options.length);
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null);
const PERM: Record<StatementKind, string> = { customer: "contact.view_ledger", supplier: "contact.view_ledger", expense: "expense.view_all", staff: "expense.view_all", account: "account.view", ledger: "account.view" };

/** One statement shape for every kind: opening → dated rows with a running balance → closing. */
const STATEMENT_PAGE = 100; // not exported ("use server"); the result carries pageSize
/**
 * One page of entries (`page`, STATEMENT_PAGE each) or, for an export, `all` of them. Every kind pages in SQL
 * (ledger.ts, gl.ts, account-statement.ts, the expense query below); totals are always the whole period's.
 */
export async function partyStatement(raw: { kind: StatementKind; id: number; key?: string; from?: string | null; to?: string | null; page?: number; all?: boolean }): Promise<PartyStatement> {
  const p = z.object({ kind: z.enum(["customer", "supplier", "expense", "staff", "account", "ledger"]), id: z.coerce.number().int(), key: z.string().max(80).optional(), from: DATE, to: DATE,
    page: z.coerce.number().int().min(1).max(100000).default(1), all: z.boolean().default(false) }).parse(raw);
  const size = STATEMENT_PAGE;
  const paging = { page: p.all ? 1 : p.page, pageSize: size };
  const glPage = p.all ? undefined : { page: p.page, size };
  const session = await requireSession();
  if (!can(session, PERM[p.kind])) throw new AppError(`You need permission: ${PERM[p.kind]}`);
  const db = await getDb(); const bid = session.business!.id;
  const range = { from: p.from ?? undefined, to: p.to ?? undefined };

  if (p.kind === "customer" || p.kind === "supplier") {
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, p.id), eq(s.contacts.businessId, bid)) });
    if (!c) throw new AppError("Contact not found");
    // paged in SQL from the latest entry back (the grid shows newest first)
    const l = await contactLedger(db, c.id, p.kind, { ...range, page: p.all ? undefined : { page: p.page, size } });
    const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund", investment: "Investment", journal: "Journal" };
    const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/" };
    const rows = l.rows.map((r) => ({ at: r.at, ref: r.ref, href: r.paymentId == null && r.docId && HREF[r.kind] ? `${HREF[r.kind]}${r.docId}` : null, particulars: [LABEL[r.kind] ?? r.kind, r.account ?? r.method, r.note].filter(Boolean).join(" · "), debit: r.debit, credit: r.credit, balance: r.balance }));
    return { kind: p.kind, id: c.id, title: c.displayName, sub: c.mobile, from: p.from, to: p.to,
      debitLabel: p.kind === "customer" ? "Billed" : "Bill", creditLabel: p.kind === "customer" ? "Received" : "Paid", balanceLabel: p.kind === "customer" ? "Receivable" : "Payable",
      opening: l.opening, closing: l.closing, totalDebit: l.debit, totalCredit: l.credit, rows, total: l.total, ...paging, newestFirst: true,
      ledger: { rows: l.rows, opening: l.opening, closing: l.closing, side: p.kind } };
  }

  if (p.kind === "ledger") {
    const key = p.key ?? "";
    if (!/^(ledger:\d+|sys:[a-z_]+|tax:(in|out):.+)$/.test(key)) throw new AppError("Pick a ledger");
    const [info, st] = await Promise.all([describeLedgers(session, [key]), ledgerStatement(session, key, range, glPage)]);
    const i = info.get(key);
    return { kind: "ledger", id: 0, title: i?.name ?? key, sub: groupOf(i?.group ?? "")?.name ?? null, from: p.from, to: p.to,
      debitLabel: "Debit", creditLabel: "Credit", balanceLabel: "Balance (Dr +)", opening: st.opening, closing: st.closing, totalDebit: st.debit, totalCredit: st.credit,
      rows: st.lines.map((l) => ({ at: l.at, ref: l.ref, href: null, particulars: l.note ?? "", debit: l.debit, credit: l.credit, balance: l.balance })), total: st.total, ...paging, newestFirst: false };
  }
  if (p.kind === "account") {
    const st = await paymentAccountStatement(session, p.id, { ...range, page: p.all ? undefined : { page: p.page, size } });
    const rows = st.rows.map((r) => ({ at: r.at, ref: r.docNos ?? r.ref, href: null, particulars: [r.kind, r.contactName, r.method, r.detail, r.note].filter(Boolean).join(" · "), debit: r.inflow, credit: r.outflow, balance: r.balance }));
    return { kind: "account", id: p.id, title: st.account.name, sub: [st.account.bankName, st.account.accountNumber].filter(Boolean).join(" · ") || null, from: p.from, to: p.to,
      debitLabel: "In", creditLabel: "Out", balanceLabel: "Balance", opening: st.opening, closing: st.closing, totalDebit: st.totalIn, totalCredit: st.totalOut, rows, total: st.total, ...paging, newestFirst: false };
  }

  if (p.kind === "staff") {
    const [u] = await db.select({ f: s.users.firstName, l: s.users.lastName }).from(s.users).where(and(eq(s.users.id, p.id), eq(s.users.businessId, bid)));
    if (!u) throw new AppError("Not found");
    const st = await ledgerStatement(session, `staff:${p.id}`, range, glPage);
    return { kind: "staff", id: p.id, title: [u.f, u.l].filter(Boolean).join(" "), sub: "Staff ledger — Dr = given / advance, Cr = salary due", from: p.from, to: p.to,
      debitLabel: "Given (Dr)", creditLabel: "Due to them (Cr)", balanceLabel: "Balance (+ advance / − payable)", opening: st.opening, closing: st.closing, totalDebit: st.debit, totalCredit: st.credit,
      rows: st.lines.map((l) => ({ at: l.at, ref: l.ref, href: l.docType === "expense" && l.srcId ? `/expenses/${l.srcId}` : null, particulars: l.note ?? "", debit: l.debit, credit: l.credit, balance: l.balance })), total: st.total, ...paging, newestFirst: false };
  }
  // expense head: every final expense in the period with a running total
  const who = p.kind === "expense"
    ? (await db.select({ name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.id, p.id), eq(s.expenseCategories.businessId, bid))))[0]?.name
    : await db.select({ f: s.users.firstName, l: s.users.lastName }).from(s.users).where(and(eq(s.users.id, p.id), eq(s.users.businessId, bid))).then((r) => (r[0] ? [r[0].f, r[0].l].filter(Boolean).join(" ") : undefined));
  if (!who) throw new AppError("Not found");
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const localDay = sql`(${s.documents.docDate} at time zone ${tz})::date`;
  const base = and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), eq(s.documents.status, "final"), p.kind === "expense" ? eq(s.documents.expenseCategoryId, p.id) : eq(s.documents.expenseForUserId, p.id));
  const inWindow = and(base, p.from ? sql`${localDay} >= ${p.from}::date` : undefined, p.to ? sql`${localDay} <= ${p.to}::date` : undefined);
  // the period's figures in SQL; only one page of expenses (oldest first) is read, each with its running total
  const order = sql`${s.documents.docDate}, ${s.documents.id}`;
  const [[op], [tot], list] = await Promise.all([
    p.from ? db.select({ v: sql<string>`coalesce(sum(${s.documents.grandTotal}), 0)` }).from(s.documents).where(and(base, sql`${localDay} < ${p.from}::date`)) : Promise.resolve([{ v: "0" }]),
    db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${s.documents.grandTotal}), 0)`, debit: sql<string>`coalesce(sum(round(${s.documents.grandTotal}, 2)), 0)` }).from(s.documents).where(inWindow),
    db.select({ id: s.documents.id, at: s.documents.docDate, docNo: s.documents.docNo, total: s.documents.grandTotal, paid: s.documents.paidTotal, notes: s.documents.notes, cat: s.expenseCategories.name, contact: s.contacts.displayName, fu: s.users.firstName,
        run: sql<string>`sum(${s.documents.grandTotal}) over (order by ${order} rows between unbounded preceding and current row)` })
      .from(s.documents).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.documents.expenseCategoryId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.users, eq(s.users.id, s.documents.expenseForUserId))
      .where(inWindow).orderBy(s.documents.docDate, s.documents.id).limit(p.all ? 1_000_000 : size).offset(p.all ? 0 : (p.page - 1) * size),
  ]);
  const start = new Decimal(op?.v ?? 0); const opening = start.toFixed(2);
  const rows: StatementRow[] = list.map((r) => {
    const unpaid = new Decimal(r.total).minus(r.paid);
    return { at: new Date(r.at).toISOString(), ref: r.docNo, href: `/expenses/${r.id}`,
      particulars: [r.fu ? `for ${r.fu}` : null, r.contact, r.notes, unpaid.gt(0.005) ? `unpaid ${unpaid.toFixed(2)}` : null].filter(Boolean).join(" · ") || "Expense",
      debit: new Decimal(r.total).toFixed(2), credit: "", balance: start.plus(r.run).toFixed(2) };
  });
  return { kind: p.kind, id: p.id, title: who, sub: null, from: p.from, to: p.to,
    debitLabel: "Amount", creditLabel: "", balanceLabel: "Running total", opening, closing: start.plus(tot?.sum ?? 0).toFixed(2), totalDebit: new Decimal(tot?.debit ?? 0).toFixed(2), totalCredit: "0.00", rows, total: tot?.n ?? 0, ...paging, newestFirst: false };
}

/**
 * A chart ledger key as a Money-window party (Pay / Receive buttons on /accounts): contacts, cash / bank accounts,
 * expense heads (Pay only), staff and chart ledgers. Built-in / tax ledgers are not paid directly (use a journal).
 */
export async function partyOptionForKey(key: string, direction: "in" | "out"): Promise<PartyOption | null> {
  const session = await requireSession();
  const db = await getDb(); const bid = session.business!.id;
  const m = /^(contact|account|expense|staff|ledger):(\d+)(?::[cs])?$/.exec(key);
  if (!m) return null;
  const kind = m[1] as PartyKind, id = Number(m[2]);
  if (kind === "contact") {
    const [c] = await db.select({ name: s.contacts.displayName, kind: s.contacts.kind, mobile: s.contacts.mobile }).from(s.contacts).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
    if (!c) return null;
    const modes = contactModes(session, direction, c.kind);
    return modes.length ? { kind, id, name: c.name, sub: c.mobile, contactKind: c.kind, modes } : null;
  }
  if (kind === "expense") {
    if (direction !== "out") return null;
    const [c] = await db.select({ name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.id, id), eq(s.expenseCategories.businessId, bid)));
    return c ? { kind, id, name: c.name, sub: "Expense", modes: modesFor("expense", direction) } : null;
  }
  if (kind === "staff") {
    const [u] = await db.select({ f: s.users.firstName, l: s.users.lastName, username: s.users.username }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, bid)));
    return u ? { kind, id, name: [u.f, u.l].filter(Boolean).join(" "), sub: `Staff · ${u.username}`, modes: modesFor("staff", direction) } : null;
  }
  if (kind === "account") {
    const [a] = await db.select({ name: s.paymentAccounts.name, bank: s.paymentAccounts.bankName }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.id, id), eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt)));
    return a ? { kind, id, name: a.name, sub: a.bank, modes: modesFor("account", direction) } : null;
  }
  const [l] = await db.select({ name: s.ledgers.name, group: s.ledgers.groupKey }).from(s.ledgers).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt)));
  return l ? { kind: "ledger", id, name: l.name, sub: groupOf(l.group)?.name ?? null, modes: modesFor("ledger", direction) } : null;
}
