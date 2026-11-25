import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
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

/** Journal voucher (modules/accounting.md §Journal): rows of debit ledger · credit ledger · amount, all in one transaction. */
export const journalSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  locationId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()),
  narration: z.string().trim().max(300).nullable().default(null),
  rows: z.array(z.object({
    drKey: z.string().min(1, "Pick the debit account"), crKey: z.string().min(1, "Pick the credit account"),
    amount: z.coerce.number({ message: "Enter the amount" }).positive("Amount must be > 0"),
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
 * Every ledger key a journal names must be one of this business's: a customer on its customer side / a supplier on its
 * supplier side (a contact that is both, either side), a staff member, a chart ledger, a built-in ledger, a GST ledger.
 */
export async function assertLedgerKeys(tx: Tx, businessId: number, keys: string[]) {
  const ids = { contact: new Map<number, Set<string>>(), staff: new Set<number>(), ledger: new Set<number>() };
  for (const k of keys) {
    const kind = k.split(":")[0] ?? "";
    if (NOT_IN_JOURNAL[kind]) throw new AppError(NOT_IN_JOURNAL[kind]!);
    let m: RegExpExecArray | null;
    if ((m = KEY_RE.contact.exec(k))) { const id = Number(m[1]); (ids.contact.get(id) ?? ids.contact.set(id, new Set()).get(id)!).add(m[2]!); }
    else if ((m = KEY_RE.staff.exec(k))) ids.staff.add(Number(m[1]));
    else if ((m = KEY_RE.ledger.exec(k))) ids.ledger.add(Number(m[1]));
    else if ((m = KEY_RE.sys.exec(k))) { if (!Object.prototype.hasOwnProperty.call(SYS, m[1]!)) throw new AppError(`Unknown account "${k}"`); }
    else if (!KEY_RE.tax.test(k)) throw new AppError(`Unknown account "${k}" — pick it from the list`);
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
  await assertLedgerKeys(tx, bid, input.rows.flatMap((r) => [r.drKey, r.crKey]));
  const at = docDateOf(input.date, new Date(), session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at);
  const total = input.rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toDecimalPlaces(2);
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: "journal", fyStartMonth: session.business!.fyStartMonth ?? 4 },
    async (n) => (await tx.select({ id: s.journals.id }).from(s.journals).where(and(eq(s.journals.businessId, bid), eq(s.journals.docNo, n))).limit(1)).length > 0);
  const [j] = await tx.insert(s.journals).values({ businessId: bid, locationId: input.locationId, docNo, journalDate: at, narration: input.narration, total: total.toFixed(4), createdBy: session.user.id }).returning({ id: s.journals.id });
  await tx.insert(s.journalLines).values(input.rows.map((r, i) => ({ journalId: j!.id, lineNo: i + 1, drKey: r.drKey, crKey: r.crKey, amount: new Decimal(r.amount).toFixed(4), narration: r.narration })));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "journal", entityId: j!.id, action: "created", changes: { docNo, rows: input.rows.length, total: total.toFixed(2) } });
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
    + (select count(*) from payments p where p.business_id = ${businessId} and p.ledger_key = ${key} and p.deleted_at is null) as n`);
  return Number(r?.n ?? 0) > 0;
}
