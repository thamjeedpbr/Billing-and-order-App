import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { SYS, parseKey } from "@/lib/accounts/chart";
import { nextUniqueNumber } from "./numbering";
import { docDateOf } from "./expense-post";
import type { Tx } from "./stock";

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

/**
 * Every ledger key a journal may name must be this business's: contacts (with their side), payment accounts, expense
 * heads, chart ledgers, and built-in ledgers. Tax ledgers are left to documents.
 */
export async function assertLedgerKeys(tx: Tx, businessId: number, keys: string[]) {
  const want = (kind: string) => [...new Set(keys.map(parseKey).filter((p) => p.kind === kind).map((p) => p.id))].filter((n): n is number => n != null);
  for (const k of keys) {
    const p = parseKey(k);
    if (p.kind === "sys" ? !SYS[p.rest] : !["contact", "account", "expense", "ledger", "staff"].includes(p.kind) || p.id == null) throw new AppError(`Unknown account "${k}"`);
    if (p.kind === "contact" && !/^contact:\d+:[cs]$/.test(k)) throw new AppError("Pick the customer / supplier from the list");
  }
  const check = async (ids: number[], q: () => Promise<Array<{ id: number }>>, label: string) => {
    if (!ids.length) return; const found = new Set((await q()).map((r) => Number(r.id)));
    if (ids.some((i) => !found.has(i))) throw new AppError(`Pick a valid ${label}`);
  };
  await check(want("contact"), () => tx.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.businessId, businessId), inArray(s.contacts.id, want("contact")))), "customer / supplier");
  await check(want("account"), () => tx.select({ id: s.paymentAccounts.id }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, businessId), inArray(s.paymentAccounts.id, want("account")))), "cash / bank account");
  await check(want("expense"), () => tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, businessId), inArray(s.expenseCategories.id, want("expense")))), "expense head");
  await check(want("staff"), () => tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, businessId), inArray(s.users.id, want("staff")))), "staff member");
  await check(want("ledger"), () => tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, businessId), isNull(s.ledgers.deletedAt), inArray(s.ledgers.id, want("ledger")))), "ledger");
}

export async function createJournalTx(tx: Tx, session: Session, input: JournalInput) {
  const bid = session.business!.id;
  if (input.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  for (const [i, r] of input.rows.entries()) {
    if (r.drKey.replace(/:[cs]$/, "") === r.crKey.replace(/:[cs]$/, "")) throw new AppError(`Row ${i + 1}: debit and credit must be different accounts`, `rows.${i}`);
  }
  await assertLedgerKeys(tx, bid, input.rows.flatMap((r) => [r.drKey, r.crKey]));
  const at = docDateOf(input.date);
  const total = input.rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toDecimalPlaces(2);
  const docNo = await nextUniqueNumber(tx as never, { businessId: bid, docType: "journal", fyStartMonth: session.business!.fyStartMonth ?? 4, now: at },
    async (n) => (await tx.select({ id: s.journals.id }).from(s.journals).where(and(eq(s.journals.businessId, bid), eq(s.journals.docNo, n))).limit(1)).length > 0);
  const [j] = await tx.insert(s.journals).values({ businessId: bid, locationId: input.locationId, docNo, journalDate: at, narration: input.narration, total: total.toFixed(4), createdBy: session.user.id }).returning({ id: s.journals.id });
  await tx.insert(s.journalLines).values(input.rows.map((r, i) => ({ journalId: j!.id, lineNo: i + 1, drKey: r.drKey, crKey: r.crKey, amount: new Decimal(r.amount).toFixed(4), narration: r.narration })));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "journal", entityId: j!.id, action: "created", changes: { docNo, rows: input.rows.length, total: total.toFixed(2) } });
  return { id: j!.id, docNo, total: total.toFixed(2) };
}

export async function cancelJournalTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [j] = await tx.select().from(s.journals).where(and(eq(s.journals.id, id), eq(s.journals.businessId, bid))).for("update");
  if (!j) throw new AppError("Journal not found");
  if (j.cancelledAt) throw new AppError("This journal is already cancelled");
  await tx.update(s.journals).set({ cancelledAt: new Date(), updatedAt: new Date() }).where(eq(s.journals.id, id));
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "journal", entityId: id, action: "cancelled", changes: { docNo: j.docNo } });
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
