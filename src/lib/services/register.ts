"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session, assertServerSession, requireSession } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";
import { assertShopOn } from "./numbering";
import { myLocationsWhere } from "@/lib/auth/locations";
import { branchRule } from "@/lib/payments/branch-accounts";
import { branchSetups } from "./branch-accounts";

/** modules/payments.md §4 — one open register per cashier; POS payments carry cash_register_id; totals derived from payments. */
/**
 * The cashier's open register, locked FOR SHARE (review M1): a payment posted onto it holds the row until its transaction
 * ends, so a close (FOR UPDATE) waits for it — and a payment that comes while a close is running waits for the close,
 * then sees the register closed (Postgres re-reads the row) and posts with no register instead of onto a closed one.
 */
export async function openRegisterFor(tx: Tx, userId: number) {
  return (await tx.select().from(s.cashRegisters).where(and(eq(s.cashRegisters.userId, userId), eq(s.cashRegisters.status, "open"))).orderBy(desc(s.cashRegisters.id)).limit(1).for("share"))[0] ?? null;
}
export async function registerTotals(tx: Tx, registerId: number) {
  const byMethod = await tx.execute<{ method: string; kind: string; is_cash: boolean; received: string; refunded: string; count: number }>(sql`
    select pm.name as method, pm.kind, pm.is_cash, coalesce(sum(p.amount) filter (where p.direction = 'in'), 0) as received, coalesce(sum(p.amount) filter (where p.direction = 'out'), 0) as refunded, count(*) filter (where p.direction = 'in') as count
    from payments p join payment_methods pm on pm.id = p.payment_method_id where p.cash_register_id = ${registerId} and p.deleted_at is null group by 1,2,3, pm.sort_order order by pm.sort_order`);
  const sales = await tx.execute<{ n: number; total: string }>(sql`select count(*) as n, coalesce(sum(grand_total), 0) as total from documents where type = 'sale' and status = 'final' and (meta->>'registerId')::bigint = ${registerId}`);
  const cashIn = byMethod.filter((m) => m.is_cash).reduce((a, m) => a.plus(m.received).minus(m.refunded), new Decimal(0));
  return { byMethod: [...byMethod], sales: Number(sales[0]?.n ?? 0), salesTotal: sales[0]?.total ?? "0", cashNet: cashIn.toFixed(2) };
}

export const openRegister = action({
  schema: z.object({ locationId: z.coerce.number().int(), openingAmount: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)) }), permission: "cash_register.open",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
    const r = await db.transaction(async (tx) => {
      if (!(await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid))))[0]) throw new AppError("Unknown location", "locationId");
      await assertShopOn(tx as never, bid, input.locationId);
      // Lock the cashier's row so a double submit can't open two registers.
      await tx.execute(sql`select id from users where id = ${session.user.id} for update`);
      if (await openRegisterFor(tx, session.user.id)) throw new AppError("You already have an open register");
      const [r] = await tx.insert(s.cashRegisters).values({ businessId: bid, locationId: input.locationId, userId: session.user.id, openingAmount: String(input.openingAmount) }).returning({ id: s.cashRegisters.id });
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "cash_register", entityId: r!.id, action: "opened", changes: { openingAmount: input.openingAmount } });
      return r;
    });
    revalidatePath("/pos"); revalidatePath("/register");
    return { id: r!.id };
  },
});
/**
 * The balance of this shop's Cash in hand account, to start the drawer from (the cashier may type another figure). It
 * only fills the box: opening a register moves no money between accounts. Null = no cash account here.
 */
export const cashInHand = action({
  schema: z.object({ locationId: z.coerce.number().int() }), permission: "cash_register.open",
  run: async ({ locationId }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    if (!can(session, "location.access_all") && !session.locationIds.includes(locationId)) throw new AppError("No access to this location", "locationId");
    const [cash] = await db.select({ id: s.paymentMethods.id, accountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), eq(s.paymentMethods.isCash, true))).orderBy(s.paymentMethods.sortOrder, s.paymentMethods.id).limit(1);
    const accountId = cash ? branchRule((await branchSetups(db, bid)).find((b) => b.id === locationId)?.setup, cash.id)?.accountId ?? cash.accountId : null;
    if (!accountId) return { account: null, balance: "0.00" };
    const [a] = await db.execute<{ name: string; balance: string }>(sql`
      select a.name, (a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.account_id = a.id and p.deleted_at is null), 0))::text as balance
        from payment_accounts a where a.id = ${accountId} and a.business_id = ${bid} and a.deleted_at is null`);
    return { account: a?.name ?? null, balance: new Decimal(a?.balance ?? 0).toFixed(2) };
  },
});
/**
 * A drawer that counts short / over at close: the cash book is set to what was counted, the difference goes to the
 * "Cash Short / Excess" ledger (sys:cash_short_excess). Posted as a payment on the cash account the register's cash
 * went into, outside the register itself (no cash_register_id) so the closed totals stay as counted.
 */
async function postCashVariance(tx: Tx, session: Session, r: typeof s.cashRegisters.$inferSelect, variance: Decimal) {
  if (variance.abs().lt(0.01)) return null;
  const bid = session.business!.id;
  const [used] = await tx.execute<{ method_id: number; account_id: number | null }>(sql`
    select p.payment_method_id as method_id, p.account_id from payments p join payment_methods pm on pm.id = p.payment_method_id
     where p.cash_register_id = ${r.id} and pm.is_cash and p.deleted_at is null group by 1, 2 order by count(*) desc limit 1`);
  const [cash] = used ? [{ id: used.method_id, defaultAccountId: used.account_id }]
    : await tx.select({ id: s.paymentMethods.id, defaultAccountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), eq(s.paymentMethods.isCash, true))).limit(1);
  if (!cash) return null;
  // nothing went through the drawer: the branch's own cash account, else the master's
  const own = used ? undefined : branchRule((await branchSetups(tx, bid)).find((b) => b.id === Number(r.locationId))?.setup, cash.id);
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: r.locationId, contactId: null, direction: variance.gt(0) ? "in" : "out", paymentMethodId: cash.id, accountId: own?.accountId ?? cash.defaultAccountId ?? null,
    amount: variance.abs().toFixed(2), paidAt: new Date(), ledgerKey: "sys:cash_short_excess", note: `Register #${r.id} ${variance.gt(0) ? "excess" : "short"} at close`, createdBy: session.user.id }).returning({ id: s.payments.id });
  return p!.id;
}

export const closeRegister = action({
  schema: z.object({ id: z.coerce.number().int(), closingAmount: z.coerce.number().min(0), note: z.string().trim().nullable().default(null), denominations: z.record(z.string(), z.coerce.number()).nullable().default(null) }), permission: "cash_register.close",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const [r] = await tx.select().from(s.cashRegisters).where(and(eq(s.cashRegisters.id, input.id), eq(s.cashRegisters.businessId, bid))).for("update");
      if (!r || r.status !== "open") throw new AppError("Register not open");
      if (r.userId !== session.user.id && !can(session, "cash_register.view_all")) throw new AppError("Not your register");
      const t = await registerTotals(tx, r.id);
      const expected = new Decimal(r.openingAmount).plus(t.cashNet);
      await tx.update(s.cashRegisters).set({ status: "closed", closedAt: new Date(), closingAmount: String(input.closingAmount), expectedAmount: expected.toFixed(2), denominations: input.denominations, closingNote: input.note, summary: t as unknown as Record<string, unknown> }).where(eq(s.cashRegisters.id, r.id));
      const variance = new Decimal(input.closingAmount).minus(expected).toDecimalPlaces(2);
      const varianceId = await postCashVariance(tx, session, r, variance);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "cash_register", entityId: r.id, action: "closed", changes: { expected: expected.toFixed(2), counted: input.closingAmount, variance: variance.toFixed(2), varianceId } });
      revalidatePath("/pos"); revalidatePath("/register");
      return { id: r.id, expected: expected.toFixed(2), variance: new Decimal(input.closingAmount).minus(expected).toFixed(2) };
    });
  },
});
export async function currentRegister(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const r = await openRegisterFor(db, session.user.id);
  if (!r) return null; return { ...r, totals: await registerTotals(db, r.id) };
}
export async function registerHistory(session: Session, q: { page?: number; pageSize?: number } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.cashRegisters.businessId, bid)]; if (!can(session, "cash_register.view_all")) conds.push(eq(s.cashRegisters.userId, session.user.id));
  else { const mine = myLocationsWhere(session, s.cashRegisters.locationId); if (mine) conds.push(mine); } // someone else's register: only of my shops
  const [rows, cnt] = await Promise.all([
    db.select({ r: s.cashRegisters, user: s.users.firstName, location: s.locations.name }).from(s.cashRegisters).innerJoin(s.users, eq(s.users.id, s.cashRegisters.userId)).innerJoin(s.locations, eq(s.locations.id, s.cashRegisters.locationId)).where(and(...conds)).orderBy(desc(s.cashRegisters.id)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)` }).from(s.cashRegisters).where(and(...conds)),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
/** The day report of a register session (register-report.ts) — Simple POS shows it at close and before closing. */
export async function registerReportFor(registerId: number) {
  const { registerReport } = await import("./register-report"); // dynamic: register-report imports registerTotals from here
  return registerReport(await requireSession(), registerId);
}
