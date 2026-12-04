import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { chargeSummary, monthsOf, periodOf, type ChargeSummary, type ChargeTerms } from "@/lib/uae/charges";

/**
 * docs/37 §12.6 — e-invoice charges for companies on Quikpair's provider: usage per month (einv_usage), bills added
 * and payments (einv_payments), and the terms on einv_assignments. Control database only. Rules: lib/uae/charges.ts.
 */

export const UAE_TZ = "Asia/Dubai";
type Assignment = typeof s.einvAssignments.$inferSelect;

const termsOf = (a: Assignment): ChargeTerms => ({
  billing: a.billing, billsIncluded: a.billsIncluded, billsPer: a.billsPer, pricePerBill: a.pricePerBill, overLimit: a.overLimit, warnPct: a.warnPct,
});
/** Charges apply only on Quikpair's provider — an own provider is paid by the company directly. */
export const chargedByUs = (a: Pick<Assignment, "mode"> | null | undefined) => a?.mode === "quikpair";

/** A bill the provider answered: count it for its month (sent = it took the bill; refused = it did not). */
export async function recordUsage(businessId: number, accountId: number | null, at: Date, timeZone: string | null | undefined, took: boolean) {
  const month = periodOf(at, timeZone || UAE_TZ, "month");
  const ctl = await getControlDb();
  await ctl.insert(s.einvUsage).values({ businessId, month, accountId, sent: took ? 1 : 0, refused: took ? 0 : 1, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [s.einvUsage.businessId, s.einvUsage.month],
      set: { accountId, updatedAt: new Date(), ...(took ? { sent: sql`${s.einvUsage.sent} + 1` } : { refused: sql`${s.einvUsage.refused} + 1` }) },
    });
}

async function countsFor(businessId: number, period: string) {
  const ctl = await getControlDb();
  const [u] = await ctl.select({ sent: sql<number>`coalesce(sum(${s.einvUsage.sent}), 0)::int` }).from(s.einvUsage)
    .where(and(eq(s.einvUsage.businessId, businessId), inArray(s.einvUsage.month, monthsOf(period))));
  const [p] = await ctl.select({
    added: sql<number>`coalesce(sum(${s.einvPayments.bills}), 0)::int`,
    paidForExtras: sql<string>`coalesce(sum(case when ${s.einvPayments.bills} = 0 then ${s.einvPayments.amount} else 0 end), 0)::text`,
  }).from(s.einvPayments).where(and(eq(s.einvPayments.businessId, businessId), eq(s.einvPayments.period, period)));
  return { sent: u?.sent ?? 0, added: p?.added ?? 0, paidForExtras: p?.paidForExtras ?? "0" };
}

/** This period's charges for a company on Quikpair's provider; null when we don't charge it. */
export async function chargesNow(businessId: number, timeZone?: string | null, at = new Date(), assignment?: Assignment | null): Promise<ChargeSummary | null> {
  const a = assignment !== undefined ? assignment
    : (await (await getControlDb()).select().from(s.einvAssignments).where(eq(s.einvAssignments.businessId, businessId)))[0] ?? null;
  if (!a || !chargedByUs(a)) return null;
  const period = periodOf(at, timeZone || UAE_TZ, a.billsPer);
  return chargeSummary(period, termsOf(a), await countsFor(businessId, period));
}

/** Month by month (or year by year) for the statement: periods with any use or payment, newest first. */
export async function chargeStatement(businessId: number, a: Assignment, timeZone?: string | null, limit = 12): Promise<ChargeSummary[]> {
  const ctl = await getControlDb();
  const year = a.billsPer === "year";
  const used = await ctl.select({ month: s.einvUsage.month }).from(s.einvUsage).where(eq(s.einvUsage.businessId, businessId));
  const paid = await ctl.select({ period: s.einvPayments.period }).from(s.einvPayments).where(eq(s.einvPayments.businessId, businessId));
  const now = periodOf(new Date(), timeZone || UAE_TZ, a.billsPer);
  const periods = new Set<string>([now]);
  for (const u of used) periods.add(year ? u.month.slice(0, 4) : u.month);
  for (const p of paid) if (year ? /^\d{4}$/.test(p.period) : /^\d{4}-\d{2}$/.test(p.period)) periods.add(p.period);
  const list = [...periods].sort().reverse().slice(0, limit);
  return Promise.all(list.map(async (period) => chargeSummary(period, termsOf(a), await countsFor(businessId, period))));
}

/** The latest bills added / payments, for the card. */
export async function chargePayments(businessId: number, limit = 20) {
  const ctl = await getControlDb();
  return ctl.select({ id: s.einvPayments.id, period: s.einvPayments.period, bills: s.einvPayments.bills, amount: s.einvPayments.amount, method: s.einvPayments.method,
    reference: s.einvPayments.reference, note: s.einvPayments.note, paidAt: s.einvPayments.paidAt })
    .from(s.einvPayments).where(eq(s.einvPayments.businessId, businessId)).orderBy(sql`${s.einvPayments.paidAt} desc`).limit(limit);
}
