"use server";
import { revalidatePath } from "next/cache";
import { and, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, requireSession } from "@/lib/auth/session";
import { CUSTOM_GROUPS, SYS, contactKey, groupOf } from "@/lib/accounts/chart";
import { cancelJournalTx, createJournalTx, journalSchema, ledgerInUse } from "./journal-post";
import { postSalariesTx, salaryPostSchema } from "./money-post";
import { describeLedgers, ledgerStatement, type StatementLine } from "./gl";
import { logEvent } from "@/lib/db/log";
import { myLocationsSql } from "@/lib/auth/locations";

/** Accounting actions (modules/accounting.md): ledger picker, journal vouchers, chart ledgers, ledger statements. */

export type LedgerOption = { key: string; name: string; sub: string | null };
export type LedgerGroupOpt = { label: string; options: LedgerOption[] };

/** Every account a journal row (or the statement picker) can name, grouped; a contact that is both appears per side. */
export async function searchLedgersAction(q: string): Promise<LedgerGroupOpt[]> {
  const session = await requireSession();
  if (!can(session, "account.journal.create") && !can(session, "account.view")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0; const lim = has ? 15 : 8;
  const [contacts, ledgers, staff, comps] = await Promise.all([
    db.select({ id: s.contacts.id, name: s.contacts.displayName, kind: s.contacts.kind, mobile: s.contacts.mobile }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false), has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined)).orderBy(s.contacts.displayName).limit(lim * 2),
    db.select({ id: s.ledgers.id, name: s.ledgers.name, group: s.ledgers.groupKey }).from(s.ledgers)
      .where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), has ? ilike(s.ledgers.name, term) : undefined)).orderBy(s.ledgers.name).limit(lim),
    db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), has ? or(ilike(s.users.firstName, term), ilike(s.users.lastName, term), ilike(s.users.username, term)) : undefined)).orderBy(s.users.firstName).limit(lim),
    db.execute<{ comp: string }>(sql`select distinct c->>'component' as comp from documents d, jsonb_array_elements(d.tax_breakup) c where d.business_id = ${bid} and c->>'component' is not null`),
  ]);
  const parties: LedgerOption[] = contacts.flatMap((c) => {
    const out: LedgerOption[] = [];
    if (c.kind !== "supplier") out.push({ key: contactKey(c.id, "customer"), name: c.name, sub: c.kind === "both" ? "Customer side" : "Customer" });
    if (c.kind !== "customer") out.push({ key: contactKey(c.id, "supplier"), name: c.name, sub: c.kind === "both" ? "Supplier side" : "Supplier" });
    return out;
  });
  const lc = q.trim().toLowerCase();
  // GST ledgers the books already carry (set off input against output, clear a liability)
  const taxes: LedgerOption[] = [...new Set(["Tax", ...comps.map((c) => c.comp)])].flatMap((c) => [
    { key: `tax:out:${c}`, name: `Output ${c}`, sub: "Duties & Taxes" }, { key: `tax:in:${c}`, name: `Input ${c}`, sub: "Duties & Taxes" }]);
  const sys = Object.entries(SYS).filter(([, v]) => !has || v.name.toLowerCase().includes(lc)).map(([k, v]) => ({ key: `sys:${k}`, name: v.name, sub: groupOf(v.group)?.name ?? null }));
  return [
    { label: "Customers & suppliers", options: parties.slice(0, lim * 2) },
    { label: "Staff", options: staff.map((u) => ({ key: `staff:${u.id}`, name: [u.first, u.last].filter(Boolean).join(" "), sub: "Staff ledger" })) },
    { label: "Chart ledgers", options: ledgers.map((l) => ({ key: `ledger:${l.id}`, name: l.name, sub: groupOf(l.group)?.name ?? null })) },
    { label: "GST", options: taxes.filter((x) => !has || x.name.toLowerCase().includes(lc)) },
    { label: "Built-in", options: sys.slice(0, lim) },
  ].filter((g) => g.options.length);
}

export const createJournal = action({
  schema: journalSchema, permission: "account.journal.create",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => createJournalTx(tx, session, input));
    revalidatePath("/money"); revalidatePath("/accounts", "layout"); revalidatePath("/contacts", "layout");
    return res;
  },
});

export const cancelJournal = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "account.journal.cancel",
  run: async ({ id }, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => cancelJournalTx(tx, session, id));
    revalidatePath("/money"); revalidatePath("/accounts", "layout"); revalidatePath("/contacts", "layout");
    return res;
  },
});

export type JournalEntry = { journalId: number; docNo: string; cancelled: boolean; lineNo: number; dr: string; cr: string; amount: string; narration: string | null };

/** Journals of one day (the list under the journal grid), names resolved. */
export async function journalEntries(date: string): Promise<JournalEntry[]> {
  const session = await requireSession();
  if (!can(session, "account.journal.view") && !can(session, "account.journal.create")) return [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const db = await getDb(); const bid = session.business!.id; const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const rows = await db.execute<{ id: number; doc_no: string; cancelled: boolean; line_no: number; dr_key: string; cr_key: string; amount: string; narration: string | null }>(sql`
    select j.id, j.doc_no, j.cancelled_at is not null as cancelled, l.line_no, l.dr_key, l.cr_key, l.amount, coalesce(l.narration, j.narration) as narration
      from journals j join journal_lines l on l.journal_id = j.id
     where j.business_id = ${bid} and (j.journal_date at time zone ${tz})::date = ${date}::date and ${myLocationsSql(session, "j.location_id")}
     order by j.id desc, l.line_no`);
  const keys = [...new Set(rows.flatMap((r) => [r.dr_key.replace(/:[cs]$/, ""), r.cr_key.replace(/:[cs]$/, "")]))];
  const info = await describeLedgers(session, keys);
  const name = (k: string) => info.get(k.replace(/:[cs]$/, ""))?.name ?? k;
  return rows.map((r) => ({ journalId: Number(r.id), docNo: r.doc_no, cancelled: r.cancelled, lineNo: r.line_no, dr: name(r.dr_key), cr: name(r.cr_key), amount: new Decimal(r.amount).toFixed(2), narration: r.narration }));
}

// ------------------------------------------------------------------ chart ledgers

const ledgerSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(80),
  groupKey: z.string().refine((g) => CUSTOM_GROUPS.some((x) => x.key === g), "Pick a group"),
  openingBalance: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Enter a positive amount; pick Dr / Cr")),
  openingDc: z.enum(["dr", "cr"]).default("dr"),
  note: z.string().trim().max(200).nullable().default(null),
});

export const saveLedger = action({
  schema: ledgerSchema.extend({ id: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()) }),
  permission: "account.chart.manage",
  run: async ({ id, ...input }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const dup = await db.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), sql`lower(${s.ledgers.name}) = lower(${input.name})`));
    if (dup.some((d) => d.id !== id)) throw new AppError("A ledger with this name exists", "name");
    const values = { name: input.name, groupKey: input.groupKey, openingBalance: new Decimal(input.openingBalance).toFixed(4), openingDc: input.openingDc, note: input.note };
    let out: number;
    if (id) {
      const [l] = await db.update(s.ledgers).set({ ...values, updatedAt: new Date() }).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt))).returning({ id: s.ledgers.id });
      if (!l) throw new AppError("Ledger not found");
      out = l.id;
    } else {
      const [l] = await db.insert(s.ledgers).values({ businessId: bid, ...values }).returning({ id: s.ledgers.id });
      out = l!.id;
    }
    revalidatePath("/accounts", "layout");
    return { id: out };
  },
});

export const deleteLedger = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "account.chart.manage",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      if (await ledgerInUse(tx, bid, id)) throw new AppError("This ledger has entries — it can't be deleted");
      await tx.update(s.ledgers).set({ deletedAt: new Date() }).where(and(eq(s.ledgers.id, id), eq(s.ledgers.businessId, bid)));
      revalidatePath("/accounts", "layout");
      return { ok: true };
    });
  },
});

/** Ledger statement for any key, 100 entries a page (balances carried over from earlier pages; totals are the period's). */
export async function ledgerStatementAction(key: string, from: string | null, to: string | null, page = 1): Promise<{ name: string; group: string; opening: string; debit: string; credit: string; closing: string; lines: StatementLine[]; total: number }> {
  const session = await requireSession();
  if (!can(session, "account.view") && !can(session, "report.ledger")) throw new AppError("You need permission: account.view");
  const ok = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
  const k = key.replace(/:[cs]$/, "");
  const [info, st] = await Promise.all([describeLedgers(session, [k]), ledgerStatement(session, k, { from: ok(from), to: ok(to) }, { page: Number(page) || 1, size: 100 })]);
  const i = info.get(k);
  return { name: i?.name ?? k, group: groupOf(i?.group ?? "")?.name ?? "", ...st };
}

// ------------------------------------------------------------------ post salaries (modules/accounting.md §Staff ledgers)

export type SalarySheetRow = { userId: number; name: string; username: string; balance: string; lastAmount: string | null; postedThisMonth: string | null };
export type SalarySheet = { month: string; label: string; heads: Array<{ id: number; name: string }>; headId: number | null; rows: SalarySheetRow[] };

const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Everything the Post salaries sheet needs: active staff, each one's ledger balance (+ advance / − payable), the amount
 * posted to them last time (pre-fill) and whether this month was already posted; the salary expense head.
 */
export async function salarySheet(month: string): Promise<SalarySheet> {
  const session = await requireSession();
  if (!can(session, "account.journal.create")) throw new AppError("You need permission: account.journal.create");
  if (!/^\d{4}-\d{2}$/.test(month)) throw new AppError("Pick a month");
  const db = await getDb(); const bid = session.business!.id;
  const [users, heads] = await Promise.all([
    db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, username: s.users.username }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true))).orderBy(s.users.firstName),
    db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories)
      .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt))).orderBy(s.expenseCategories.name),
  ]);
  const prefer = ["salaries & wages", "salary", "salaries"];
  const head = prefer.map((n) => heads.find((h) => h.name.toLowerCase() === n)).find(Boolean) ?? null;
  const ids = users.map((u) => u.id);
  const [bal, last, posted] = ids.length ? await Promise.all([
    db.execute<{ key: string; v: string }>(sql`select k as key, sum(v) as v from (
        select 'staff:' || d.expense_for_user_id as k, -d.grand_total as v from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.expense_for_user_id is not null
        union all
        select 'staff:' || ed.expense_for_user_id, pa.amount from payment_allocations pa join documents ed on ed.id = pa.document_id join payments p on p.id = pa.payment_id
          where ed.business_id = ${bid} and ed.type = 'expense' and ed.expense_for_user_id is not null and p.deleted_at is null
        union all
        select p.ledger_key, case when p.direction = 'out' then p.amount else -p.amount end from payments p where p.business_id = ${bid} and p.deleted_at is null and p.ledger_key like 'staff:%'
        union all
        select l.dr_key, l.amount from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null and l.dr_key like 'staff:%'
        union all
        select l.cr_key, -l.amount from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid} and j.cancelled_at is null and l.cr_key like 'staff:%'
      ) x group by k`),
    // last salary: the newest salary-head expense for the person (posted here or "Salary (paid now)" in the Money window)
    head ? db.execute<{ key: string; amount: string }>(sql`select distinct on (d.expense_for_user_id) 'staff:' || d.expense_for_user_id as key, d.grand_total as amount from documents d
      where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.expense_for_user_id is not null and d.expense_category_id = ${head.id}
      order by d.expense_for_user_id, d.doc_date desc, d.id desc`) : Promise.resolve([] as Array<{ key: string; amount: string }>),
    db.execute<{ key: string; amount: string }>(sql`select 'staff:' || d.expense_for_user_id as key, sum(d.grand_total) as amount from documents d
      where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.meta->>'salaryMonth' = ${month} group by 1`),
  ]) : [[], [], []];
  const val = (rows: Array<{ key: string; [k: string]: string }>, key: string, f: string) => rows.find((r) => r.key === key)?.[f] ?? null;
  return {
    month, label: monthLabel(month), heads, headId: head?.id ?? null,
    rows: users.map((u) => {
      const key = `staff:${u.id}`;
      const b = val(bal as never, key, "v"); const l = val(last as never, key, "amount"); const p = val(posted as never, key, "amount");
      return { userId: u.id, name: [u.first, u.last].filter(Boolean).join(" "), username: u.username, balance: new Decimal(b ?? 0).toFixed(2), lastAmount: l ? new Decimal(l).toFixed(2) : null, postedThisMonth: p ? new Decimal(p).toFixed(2) : null };
    }),
  };
}

/** Post salaries for the month: an unpaid salary expense per person (advances set off) — money-post.ts postSalariesTx. */
export const postSalaries = action({
  schema: salaryPostSchema, permission: "expense.create",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => postSalariesTx(tx, session, input));
    revalidatePath("/money"); revalidatePath("/expenses"); revalidatePath("/accounts", "layout");
    return res;
  },
});

/** Close the books up to a date (inclusive) or reopen them (null) — period-lock.ts enforces it on every change. */
export const setBooksLock = action({
  schema: z.object({ until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable() }), permission: "account.lock_books",
  run: async ({ until }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    await db.transaction(async (tx) => {
      const [b] = await tx.select({ was: s.businesses.booksLockedUntil }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
      await tx.update(s.businesses).set({ booksLockedUntil: until, updatedAt: new Date() }).where(eq(s.businesses.id, bid));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: until ? "books_locked" : "books_unlocked", changes: { from: b?.was ?? null, to: until } });
    });
    revalidatePath("/accounts", "layout");
    return { until };
  },
});
