import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { SYS } from "@/lib/accounts/chart";
import { nextUniqueNumber } from "./numbering";
import { docDateOf } from "./expense-post";
import type { Tx } from "./stock";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { moneyAmount } from "@/lib/money-input";

/** Journal voucher (modules/accounting.md §Journal): rows of debit ledger · credit ledger · amount, all in one transaction. */
export const journalSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  locationId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()),
  narration: z.string().trim().max(300).nullable().default(null),
  rows: z.array(z.object({
    drKey: z.string().min(1, "Pick the debit account"), crKey: z.string().min(1, "Pick the credit account"),
    amount: moneyAmount("Amount must be > 0", "Enter the amount"),
    narration: z.string().trim().max(300).nullable().default(null),
  })).min(1, "Add at least one row"),
});
export type JournalInput = z.infer<typeof journalSchema>;

/** The only key shapes a journal row may carry (canonical: no leading zeros, no extra segments). */
const KEY_RE = {
  contact: /^contact:([1-9]\d*):([cs])$/,
  staff: /^staff:([1-9]\d*)$/,
  ledger: /^ledger:([1-9]\d*)$/,
  sys: /^sys:([a-z_]+)$/,
  tax: /^tax:(in|out):([A-Za-z0-9][A-Za-z0-9 _%().\/-]{0,39})$/,
};
/** Money and expenses are not journalled: cash / bank moves through Money › Receive / Pay, expenses through Expenses — so the cash book and expense reports always show them. */
const NOT_IN_JOURNAL: Record<string, string> = {
  account: "Cash / bank can't be used in a journal — record money in or out from Money › Receive / Pay",
  expense: "Expense heads can't be used in a journal — record the expense in Expenses (unpaid if it isn't paid yet)",
};
/**
 * Built-in trading ledgers only bills post to (review L5): a journal into Sales / Purchase moves turnover with no bill,
 * no tax and no stock behind it, and the sales / purchase registers would no longer add up to the books.
 */
export const SYS_NOT_IN_JOURNAL = new Set(["sales", "sales_return", "purchase", "purchase_return"]);

/** Tax ledgers a journal may name: "Tax", this business's tax components and any component its bills already carry. */
export async function knownTaxComponents(tx: Tx, businessId: number) {
  const [defs, used] = await Promise.all([
    tx.select({ code: s.taxComponents.code }).from(s.taxComponents).where(and(eq(s.taxComponents.businessId, businessId), isNull(s.taxComponents.deletedAt))),
    tx.execute<{ comp: string }>(sql`select distinct c->>'component' as comp from documents d, jsonb_array_elements(case when jsonb_typeof(d.tax_breakup) = 'array' then d.tax_breakup else '[]'::jsonb end) c where d.business_id = ${businessId} and c->>'component' is not null`),
  ]);
  return new Set(["Tax", ...defs.map((d) => d.code), ...[...used].map((u) => u.comp)]);
}

/**
 * A journal only settles tax, never creates it (review L5): output tax is debited (paid over, or set off against input)
 * and input tax credited (set off, or written off). Tax charged or claimed comes from bills, so the tax return and the
 * books agree.
 */
export function assertTaxDirection(rows: Array<{ drKey: string; crKey: string }>) {
  for (const [i, r] of rows.entries()) {
    if (/^tax:in:/.test(r.drKey)) throw new AppError(`Row ${i + 1}: input tax can only be credited in a journal (set off or written off) — tax you can claim comes from purchase bills and expenses`, `rows.${i}`);
    if (/^tax:out:/.test(r.crKey)) throw new AppError(`Row ${i + 1}: output tax can only be debited in a journal (paid over or set off) — tax you charge comes from sales bills`, `rows.${i}`);
  }
}

/**
 * Every ledger key a journal names must be one of this business's: a customer on its customer side / a supplier on its
 * supplier side (a contact that is both, either side), a staff member, a chart ledger, a built-in ledger, a GST ledger.
 */
export async function assertLedgerKeys(tx: Tx, businessId: number, keys: string[]) {
  const ids = { contact: new Map<number, Set<string>>(), staff: new Set<number>(), ledger: new Set<number>() };
  const taxes = new Set<string>();
  for (const k of keys) {
    const kind = k.split(":")[0] ?? "";
    if (NOT_IN_JOURNAL[kind]) throw new AppError(NOT_IN_JOURNAL[kind]!);
    let m: RegExpExecArray | null;
    if ((m = KEY_RE.contact.exec(k))) { const id = Number(m[1]); (ids.contact.get(id) ?? ids.contact.set(id, new Set()).get(id)!).add(m[2]!); }
    else if ((m = KEY_RE.staff.exec(k))) ids.staff.add(Number(m[1]));
    else if ((m = KEY_RE.ledger.exec(k))) ids.ledger.add(Number(m[1]));
    else if ((m = KEY_RE.sys.exec(k))) {
      if (!Object.prototype.hasOwnProperty.call(SYS, m[1]!)) throw new AppError(`Unknown account "${k}"`);
      if (SYS_NOT_IN_JOURNAL.has(m[1]!)) throw new AppError(`${SYS[m[1]!]!.name} can't be used in a journal — it moves only with bills (raise a bill, return or credit note instead)`);
    }
    else if ((m = KEY_RE.tax.exec(k))) taxes.add(m[2]!);
    else throw new AppError(`Unknown account "${k}" — pick it from the list`);
  }
  if (taxes.size) {
    const known = await knownTaxComponents(tx, businessId);
    for (const t of taxes) if (!known.has(t)) throw new AppError(`Unknown tax ledger "${t}" — pick it from the list`);
  }
  if (ids.contact.size) {
    const rows = await tx.select({ id: s.contacts.id, kind: s.contacts.kind, name: s.contacts.displayName }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, businessId), isNull(s.contacts.deletedAt), inArray(s.contacts.id, [...ids.contact.keys()])));
    for (const [id, sides] of ids.contact) {
      const c = rows.find((r) => Number(r.id) === id);
      if (!c) throw new AppError("Pick a valid customer / supplier");
      // a customer-only contact has no supplier side to post to (and vice versa) — its statement would never show it
      if (sides.has("s") && c.kind === "customer") throw new AppError(`${c.name} is a customer — use the customer side`);
      if (sides.has("c") && c.kind === "supplier") throw new AppError(`${c.name} is a supplier — use the supplier side`);
    }
  }
  const check = async (want: Set<number>, q: (a: number[]) => Promise<Array<{ id: number }>>, label: string) => {
    if (!want.size) return; const found = new Set((await q([...want])).map((r) => Number(r.id)));
    if ([...want].some((i) => !found.has(i))) throw new AppError(`Pick a valid ${label}`);
  };
  await check(ids.staff, (a) => tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, businessId), isNull(s.users.deletedAt), inArray(s.users.id, a))), "staff member");
  await check(ids.ledger, (a) => tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, businessId), isNull(s.ledgers.deletedAt), inArray(s.ledgers.id, a))), "ledger");
}

export async function createJournalTx(tx: Tx, session: Session, input: JournalInput) {
  const bid = session.business!.id;
  if (input.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  for (const [i, r] of input.rows.entries()) {
    if (r.drKey.replace(/:[cs]$/, "") === r.crKey.replace(/:[cs]$/, "")) throw new AppError(`Row ${i + 1}: debit and credit must be different accounts`, `rows.${i}`);
  }
  assertTaxDirection(input.rows);
  await assertLedgerKeys(tx, bid, input.rows.flatMap((r) => [r.drKey, r.crKey]));
  return insertJournalTx(tx, { businessId: bid, userId: session.user.id, date: input.date, tz: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4, locationId: input.locationId, narration: input.narration, rows: input.rows });
}

/** Number and save a journal whose rows are already checked (createJournalTx, and the app's own depreciation). */
export async function insertJournalTx(tx: Tx, input: { businessId: number; userId: number; date: string; tz: string; fyStartMonth: number; locationId: number | null; narration: string | null;
  rows: Array<{ drKey: string; crKey: string; amount: Decimal.Value; narration: string | null }> }) {
  const bid = input.businessId;
  const at = docDateOf(input.date, new Date(), input.tz);
  await assertOpenPeriod(tx, bid, at);
  const total = input.rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toDecimalPlaces(2);
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: "journal", at, timeZone: input.tz, fyStartMonth: input.fyStartMonth },
    async (n) => (await tx.select({ id: s.journals.id }).from(s.journals).where(and(eq(s.journals.businessId, bid), eq(s.journals.docNo, n))).limit(1)).length > 0);
  const [j] = await tx.insert(s.journals).values({ businessId: bid, locationId: input.locationId, docNo, journalDate: at, narration: input.narration, total: total.toFixed(4), createdBy: input.userId }).returning({ id: s.journals.id });
  await tx.insert(s.journalLines).values(input.rows.map((r, i) => ({ journalId: j!.id, lineNo: i + 1, drKey: r.drKey, crKey: r.crKey, amount: new Decimal(r.amount).toFixed(4), narration: r.narration })));
  await logEvent(tx, { businessId: bid, userId: input.userId, entity: "journal", entityId: j!.id, action: "created", changes: { docNo, rows: input.rows.length, total: total.toFixed(2) } });
  return { id: j!.id, docNo, total: total.toFixed(2) };
}

/** `byExpense`: the on-credit expense that made this journal is being cancelled (expense-credit.ts) — the one way it goes. */
export async function cancelJournalTx(tx: Tx, session: Session, id: number, opts: { byExpense?: boolean } = {}) {
  const bid = session.business!.id;
  const [j] = await tx.select().from(s.journals).where(and(eq(s.journals.id, id), eq(s.journals.businessId, bid))).for("update");
  if (!j) throw new AppError("Journal not found");
  if (j.cancelledAt) throw new AppError("This journal is already cancelled");
  if (!opts.byExpense) {
    const [exp] = await tx.select({ docNo: s.documents.docNo }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), sql`${s.documents.status} <> 'cancelled'`, sql`(${s.documents.meta}->>'creditJournalId')::bigint = ${id}`));
    if (exp) throw new AppError(`This journal puts expense ${exp.docNo ?? ""} on credit — cancel that expense instead`);
    const [dep] = await tx.select({ id: s.depreciationEntries.id }).from(s.depreciationEntries).where(or(eq(s.depreciationEntries.journalId, id), eq(s.depreciationEntries.reversalJournalId, id))).limit(1);
    if (dep) throw new AppError("The app posted this depreciation. Change the asset in Accounts › Fixed assets instead.");
  }
  await assertOpenPeriod(tx, bid, j.journalDate);
  await tx.update(s.journals).set({ cancelledAt: new Date(), updatedAt: new Date() }).where(eq(s.journals.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "journal", entityId: id, action: "cancelled", changes: { docNo: j.docNo } });
  return { id, docNo: j.docNo };
}

/** Is a chart ledger used anywhere (journal, Money window payment)? Then it can't be deleted. */
export async function ledgerInUse(tx: Tx, businessId: number, ledgerId: number) {
  const key = `ledger:${ledgerId}`;
  const [r] = await tx.execute<{ n: number }>(sql`select
    (select count(*) from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${businessId} and (l.dr_key = ${key} or l.cr_key = ${key}))
    + (select count(*) from payments p where p.business_id = ${businessId} and p.ledger_key = ${key} and p.deleted_at is null)
    + (select count(*) from documents d where d.business_id = ${businessId} and d.asset_ledger_id = ${ledgerId})
    + (select count(*) from fixed_assets f where f.business_id = ${businessId} and f.ledger_id = ${ledgerId}) as n`);
  return Number(r?.n ?? 0) > 0;
}
