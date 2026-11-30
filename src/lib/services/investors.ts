import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { walletBalance } from "./customer-balance";
import { logEvent } from "@/lib/db/log";

/**
 * modules/investments.md Phase 1 — investors and the money they lock for investments. The wallet is the contact's
 * existing wallet (advances, customer-balance.ts); this file keeps the investor profile and `locked_amount`, and the
 * investor's own log (`investor_entries`). Postings run on the caller's transaction; investor-actions.ts wraps them.
 */

export const investorSchema = z.object({
  contactId: z.coerce.number({ message: "Pick a contact" }).int().positive("Pick a contact"),
  defaultSharePct: z.coerce.number({ message: "Enter a %" }).min(0, "0 to 100").max(100, "0 to 100"),
  note: z.string().trim().max(300).nullable().default(null),
});
export const investorEditSchema = z.object({
  id: z.coerce.number().int(),
  defaultSharePct: z.coerce.number({ message: "Enter a %" }).min(0, "0 to 100").max(100, "0 to 100"),
  status: z.enum(s.INVESTOR_STATUSES),
  note: z.string().trim().max(300).nullable().default(null),
});
export const lockSchema = z.object({
  id: z.coerce.number().int(),
  /** null = lock everything that is free (Lock all) / unlock everything that is locked (Unlock all) */
  amount: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().positive("Amount must be more than 0").nullable()),
  note: z.string().trim().max(200).nullable().default(null),
});

/** The investor row of this business, locked for the change. */
async function investorFor(tx: Tx, session: Session, id: number) {
  const [inv] = await tx.select().from(s.investors).where(and(eq(s.investors.id, id), eq(s.investors.businessId, session.business!.id))).for("update");
  if (!inv) throw new AppError("Investor not found");
  return inv;
}

export async function createInvestorTx(tx: Tx, session: Session, input: z.infer<typeof investorSchema>) {
  assertServerSession(session);
  const bid = session.business!.id;
  const [c] = await tx.select({ id: s.contacts.id, kind: s.contacts.kind, isDefault: s.contacts.isDefault, name: s.contacts.displayName }).from(s.contacts)
    .where(and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)));
  if (!c) throw new AppError("Contact not found", "contactId");
  if (c.isDefault) throw new AppError("The walk-in customer can't be an investor", "contactId");
  // the investor's money is their customer wallet (advances received from them)
  if (c.kind === "supplier") throw new AppError(`${c.name} is a supplier only — make them a customer too (Edit › Type: both) first`, "contactId");
  const [dup] = await tx.select({ id: s.investors.id }).from(s.investors).where(and(eq(s.investors.businessId, bid), eq(s.investors.contactId, c.id)));
  if (dup) throw new AppError(`${c.name} is already an investor`, "contactId");
  const [row] = await tx.insert(s.investors).values({ businessId: bid, contactId: c.id, defaultSharePct: new Decimal(input.defaultSharePct).toFixed(4), note: input.note, createdBy: session.user.id }).returning({ id: s.investors.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "investor", entityId: row!.id, action: "created", changes: { contact: c.id, defaultSharePct: input.defaultSharePct } });
  return { id: row!.id };
}

export async function updateInvestorTx(tx: Tx, session: Session, input: z.infer<typeof investorEditSchema>) {
  assertServerSession(session);
  const inv = await investorFor(tx, session, input.id);
  const to = { defaultSharePct: new Decimal(input.defaultSharePct).toFixed(4), status: input.status, note: input.note };
  await tx.update(s.investors).set({ ...to, updatedAt: new Date() }).where(eq(s.investors.id, inv.id));
  await logEvent(tx, { businessId: inv.businessId, userId: session.user.id, entity: "investor", entityId: inv.id, action: "updated", changes: { from: { defaultSharePct: inv.defaultSharePct, status: inv.status, note: inv.note }, to } });
  return { id: inv.id };
}

/**
 * Lock part of the wallet for investments: never more than is free (wallet − already locked). Unlock: never more than
 * is locked. The investor row is locked first, so this and a spend from the wallet (spendWallet locks it too) cannot
 * both use the same money.
 */
export async function moveLockTx(tx: Tx, session: Session, input: z.infer<typeof lockSchema>, kind: "lock" | "unlock") {
  assertServerSession(session);
  const inv = await investorFor(tx, session, input.id);
  const locked = new Decimal(inv.lockedAmount);
  const wallet = await walletBalance(tx, inv.contactId, "customer");
  const free = Decimal.max(wallet.minus(locked).minus(inv.investedAmount), 0);
  const cap = kind === "lock" ? free : locked;
  const amount = (input.amount == null ? cap : new Decimal(input.amount)).toDecimalPlaces(2);
  if (amount.lte(0) || cap.lte(0.005)) throw new AppError(kind === "lock" ? "Nothing is free in the wallet to lock — add funds first" : "Nothing is locked", "amount");
  if (amount.gt(cap.plus(0.005))) throw new AppError(kind === "lock" ? `Only ${free.toFixed(2)} of the wallet is free to lock` : `Only ${locked.toFixed(2)} is locked`, "amount");
  const after = kind === "lock" ? locked.plus(amount) : Decimal.max(locked.minus(amount), 0);
  await tx.update(s.investors).set({ lockedAmount: after.toFixed(4), updatedAt: new Date() }).where(eq(s.investors.id, inv.id));
  await tx.insert(s.investorEntries).values({ businessId: inv.businessId, investorId: inv.id, kind, amount: amount.toFixed(4), lockedAfter: after.toFixed(4), note: input.note, createdBy: session.user.id });
  await logEvent(tx, { businessId: inv.businessId, userId: session.user.id, entity: "investor", entityId: inv.id, action: kind === "lock" ? "money_locked" : "money_unlocked", changes: { amount: amount.toFixed(2), lockedAfter: after.toFixed(2) } });
  return { amount: amount.toFixed(2), locked: after.toFixed(2), free: Decimal.max(wallet.minus(after).minus(inv.investedAmount), 0).toFixed(2) };
}

// ---------- reading ----------

/** The customer wallet of `contact` as SQL (same sums as customer-balance.ts walletBalance, customer side). */
export const walletSql = (contact: ReturnType<typeof sql>) => sql`greatest(
  coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
    where p.contact_id = ${contact} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = 'in' and not p.is_refund), 0)
  - coalesce((select sum(p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0)) from payments p
    where p.contact_id = ${contact} and p.deleted_at is null and p.purpose <> 'deposit' and p.direction = 'out' and p.is_refund), 0), 0)`;

export type InvestorListQuery = { search?: string; status?: "active" | "paused" | "all"; sort?: string };
export type InvestorRow = { id: number; contactId: number; name: string; mobile: string; defaultSharePct: string; status: s.InvestorStatus; wallet: string; locked: string; invested: string; free: string };

export async function listInvestors(db: Tx, session: Session, q: InvestorListQuery & { page: number; pageSize: number }) {
  const bid = session.business!.id;
  const term = q.search?.trim() ? `%${q.search.trim().toLowerCase()}%` : null;
  const where = sql`i.business_id = ${bid}
    ${q.status && q.status !== "all" ? sql`and i.status = ${q.status}` : sql``}
    ${term ? sql`and (lower(c.display_name) like ${term} or c.mobile like ${term})` : sql``}`;
  const order = q.sort === "locked" ? sql`i.locked_amount desc, c.display_name` : q.sort === "wallet" ? sql`wallet desc, c.display_name` : sql`lower(c.display_name), i.id`;
  const rows = await db.execute<{ id: number; contact_id: number; name: string; mobile: string; default_share_pct: string; status: s.InvestorStatus; wallet: string; locked: string; invested: string }>(sql`
    select i.id, i.contact_id, c.display_name as name, c.mobile, i.default_share_pct, i.status, ${walletSql(sql`c.id`)} as wallet, i.locked_amount as locked, i.invested_amount as invested
    from investors i join contacts c on c.id = i.contact_id
    where ${where} order by ${order} limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
  const [n] = await db.execute<{ n: number }>(sql`select count(*)::int as n from investors i join contacts c on c.id = i.contact_id where ${where}`);
  return {
    rows: rows.map((r): InvestorRow => {
      const w = new Decimal(r.wallet), l = new Decimal(r.locked), d = new Decimal(r.invested);
      return { id: Number(r.id), contactId: Number(r.contact_id), name: r.name, mobile: r.mobile, defaultSharePct: new Decimal(r.default_share_pct).toString(), status: r.status, wallet: w.toFixed(2), locked: l.toFixed(2), invested: d.toFixed(2), free: Decimal.max(w.minus(l).minus(d), 0).toFixed(2) };
    }),
    total: Number(n?.n ?? 0),
  };
}

/** Totals over every investor of the business: wallets, locked, in deals, free. */
export async function investorTotals(db: Tx, session: Session) {
  const [r] = await db.execute<{ n: number; wallet: string; locked: string; invested: string }>(sql`
    select count(*)::int as n, coalesce(sum(${walletSql(sql`i.contact_id`)}), 0) as wallet, coalesce(sum(i.locked_amount), 0) as locked, coalesce(sum(i.invested_amount), 0) as invested
    from investors i where i.business_id = ${session.business!.id} and i.status = 'active'`);
  const w = new Decimal(r?.wallet ?? 0), l = new Decimal(r?.locked ?? 0), d = new Decimal(r?.invested ?? 0);
  return { count: Number(r?.n ?? 0), wallet: w.toFixed(2), locked: l.toFixed(2), invested: d.toFixed(2), free: Decimal.max(w.minus(l).minus(d), 0).toFixed(2) };
}

export async function getInvestor(db: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await db.select({ inv: s.investors, name: s.contacts.displayName, mobile: s.contacts.mobile, kind: s.contacts.kind })
    .from(s.investors).innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(and(eq(s.investors.id, id), eq(s.investors.businessId, bid)));
  if (!r) return null;
  const wallet = await walletBalance(db, r.inv.contactId, "customer");
  const locked = new Decimal(r.inv.lockedAmount), invested = new Decimal(r.inv.investedAmount);
  const entries = await db.execute<{ id: number; kind: s.InvestorEntryKind; amount: string; locked_after: string; note: string | null; created_at: string; by: string | null }>(sql`
    select e.id, e.kind, e.amount, e.locked_after, e.note, e.created_at, u.first_name as by
    from investor_entries e left join users u on u.id = e.created_by where e.investor_id = ${id} and e.business_id = ${bid} order by e.created_at desc, e.id desc limit 200`);
  return {
    ...r.inv, name: r.name, mobile: r.mobile, kind: r.kind,
    wallet: wallet.toFixed(2), locked: locked.toFixed(2), invested: invested.toFixed(2), free: Decimal.max(wallet.minus(locked).minus(invested), 0).toFixed(2),
    entries: entries.map((e) => ({ id: Number(e.id), kind: e.kind, amount: new Decimal(e.amount).toFixed(2), lockedAfter: new Decimal(e.locked_after).toFixed(2), note: e.note, at: new Date(e.created_at).toISOString(), by: e.by })),
  };
}

/** The investor profile of a contact, if any (the contact page shows Locked / Free under the wallet). */
export async function investorOfContact(db: Tx, businessId: number, contactId: number) {
  const [r] = await db.select({ id: s.investors.id, locked: s.investors.lockedAmount, invested: s.investors.investedAmount, status: s.investors.status,
    // has invested at least once: money locked for investments or put into a deal (the contact's Investment tab)
    active: sql<boolean>`exists (select 1 from investor_entries ie where ie.investor_id = ${s.investors.id} and ie.kind in ('lock', 'invest'))` }).from(s.investors)
    .where(and(eq(s.investors.businessId, businessId), eq(s.investors.contactId, contactId)));
  return r ? { id: r.id, locked: new Decimal(r.locked).toFixed(2), invested: new Decimal(r.invested).toFixed(2), status: r.status, active: !!r.active } : null;
}
