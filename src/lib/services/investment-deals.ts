import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { walletBalance } from "./customer-balance";
import { refreshPaid } from "./documents";
import { nextNumber } from "./numbering";
import { inMyLocations, payPurchaseTx } from "./purchase-post";
import { assertOpenPeriod } from "./period-lock";
import type { Tx } from "./stock";

/**
 * modules/investments.md Phase 2 — "Pay with investors" on a purchase.
 *
 * The investors' money is already in the business's accounts (it came in as wallet top-ups), so paying the supplier
 * with it is an ordinary supplier payment from the account that holds it. What changes on the investor's side is
 * only `invested_amount`: the money is now in stock, still theirs, still part of their total with us (the contact
 * statement does not move), and no longer spendable or withdrawable. It is taken from the locked part first, then the
 * free part. Each investor's stake in the purchase's batches is amount / purchase total, at their profit %.
 */

const money = z.coerce.number().min(0);
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

export const dealSchema = z.object({
  purchaseId: z.coerce.number().int(),
  paidAt: z.string().min(1),
  /** how the investors' part is paid to the supplier, and the account that holds the investors' money */
  paymentMethodId: z.coerce.number({ message: "Pick how it is paid" }).int(),
  accountId: optInt,
  referenceNo: z.string().trim().max(80).nullable().default(null),
  stakes: z.array(z.object({
    investorId: z.coerce.number().int(),
    amount: z.coerce.number().positive("Enter an amount"),
    sharePct: z.coerce.number({ message: "Enter a %" }).min(0, "0 to 100").max(100, "0 to 100"),
  })).min(1, "Pick at least one investor"),
  /** the rest, from the business's own money (optional) */
  rest: z.object({ amount: money, paymentMethodId: optInt, accountId: optInt }).nullable().default(null),
  note: z.string().trim().max(200).nullable().default(null),
});
export type DealInput = z.infer<typeof dealSchema>;

/** What an investor can put into a deal: their wallet less what is already in deals (locked + free). */
const availableOf = (wallet: Decimal, inv: { lockedAmount: string; investedAmount: string }) =>
  Decimal.max(wallet.minus(inv.investedAmount), 0);

export async function payWithInvestorsTx(tx: Tx, session: Session, input: DealInput) {
  assertServerSession(session);
  const bid = session.business!.id;
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.purchaseId), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update");
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status === "cancelled") throw new AppError("This purchase is cancelled");
  const [live] = await tx.select({ dealNo: s.investmentDeals.dealNo }).from(s.investmentDeals).where(and(eq(s.investmentDeals.purchaseId, doc.id), sql`${s.investmentDeals.status} <> 'cancelled'`));
  if (live) throw new AppError(`Investors already pay for this purchase (${live.dealNo}). Undo that first to change it.`);
  const ids = input.stakes.map((x) => x.investorId);
  if (new Set(ids).size !== ids.length) throw new AppError("An investor is picked twice", "stakes");

  const due = new Decimal(doc.grandTotal).minus(doc.paidTotal);
  const total = input.stakes.reduce((a, x) => a.plus(new Decimal(x.amount).toDecimalPlaces(2)), new Decimal(0));
  const rest = new Decimal(input.rest?.amount ?? 0).toDecimalPlaces(2);
  if (total.plus(rest).gt(due.plus(0.005))) throw new AppError(`That is more than the purchase still owes (${due.toFixed(2)})`, "stakes");
  if (rest.gt(0) && !input.rest?.paymentMethodId) throw new AppError("Pick how the rest is paid", "rest.paymentMethodId");

  // the investors, locked in id order (spendWallet / Lock lock the same rows), each within what they have
  const invs = await tx.select({ inv: s.investors, name: s.contacts.displayName }).from(s.investors).innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(and(eq(s.investors.businessId, bid), inArray(s.investors.id, ids))).orderBy(s.investors.id).for("update", { of: s.investors });
  const plan: Array<{ inv: typeof s.investors.$inferSelect; name: string; amount: Decimal; sharePct: number; fromLocked: Decimal }> = [];
  for (const x of input.stakes) {
    const r = invs.find((i) => i.inv.id === x.investorId);
    if (!r) throw new AppError("Investor not found", "stakes");
    if (r.inv.status !== "active") throw new AppError(`${r.name} is paused — set them active to use their money`, "stakes");
    const amount = new Decimal(x.amount).toDecimalPlaces(2);
    const avail = availableOf(await walletBalance(tx, r.inv.contactId, "customer"), r.inv);
    if (amount.gt(avail.plus(0.005))) throw new AppError(`${r.name} has only ${avail.toFixed(2)} to invest`, "stakes");
    plan.push({ inv: r.inv, name: r.name, amount, sharePct: x.sharePct, fromLocked: Decimal.min(amount, new Decimal(r.inv.lockedAmount)) });
  }

  // the supplier is paid: the investors' part from their account, the rest from the business's own
  const paymentId = await payPurchaseTx(tx, session, doc.id, { amount: total.toNumber(), paymentMethodId: input.paymentMethodId, accountId: input.accountId, referenceNo: input.referenceNo, paidAt: input.paidAt, note: input.note ?? "Investors' money" });
  if (rest.gt(0)) await payPurchaseTx(tx, session, doc.id, { amount: rest.toNumber(), paymentMethodId: input.rest!.paymentMethodId!, accountId: input.rest!.accountId, referenceNo: input.referenceNo, paidAt: input.paidAt, note: null });

  const dealNo = await nextNumber(tx as never, { businessId: bid, docType: "investment", timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [deal] = await tx.insert(s.investmentDeals).values({ businessId: bid, dealNo, purchaseId: doc.id, investorTotal: total.toFixed(4), paymentId, note: input.note, createdBy: session.user.id }).returning({ id: s.investmentDeals.id });
  for (const p of plan) {
    const locked = new Decimal(p.inv.lockedAmount).minus(p.fromLocked);
    await tx.update(s.investors).set({ lockedAmount: locked.toFixed(4), investedAmount: new Decimal(p.inv.investedAmount).plus(p.amount).toFixed(4), updatedAt: new Date() }).where(eq(s.investors.id, p.inv.id));
    await tx.insert(s.investmentStakes).values({ businessId: bid, dealId: deal!.id, investorId: p.inv.id, amount: p.amount.toFixed(4), sharePct: new Decimal(p.sharePct).toFixed(4), fromLocked: p.fromLocked.toFixed(4) });
    await tx.insert(s.investorEntries).values({ businessId: bid, investorId: p.inv.id, kind: "invest", amount: p.amount.toFixed(4), lockedAfter: locked.toFixed(4), dealId: deal!.id, note: `${dealNo} · ${doc.docNo ?? `#${doc.id}`}`, createdBy: session.user.id });
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "investment_deal", entityId: deal!.id, action: "created", changes: { dealNo, purchase: doc.id, total: total.toFixed(2), rest: rest.toFixed(2), stakes: plan.map((p) => ({ investor: p.inv.id, amount: p.amount.toFixed(2), sharePct: p.sharePct })) } });
  return { id: deal!.id, dealNo, total: total.toFixed(2), rest: rest.toFixed(2) };
}

/**
 * Undo a deal before any of its stock is sold or sent back: the investors' supplier payment is removed (the purchase is
 * owed again), and each stake goes back where it came from — the locked part back to locked, the rest free.
 */
export async function undoDealTx(tx: Tx, session: Session, input: { id: number; reason: string | null }) {
  assertServerSession(session);
  const bid = session.business!.id;
  const [deal] = await tx.select().from(s.investmentDeals).where(and(eq(s.investmentDeals.id, input.id), eq(s.investmentDeals.businessId, bid))).for("update");
  if (!deal) throw new AppError("Deal not found");
  if (deal.status !== "open") throw new AppError(`This deal is ${deal.status}`);
  const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, deal.purchaseId)).for("update");
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Deal not found");
  const [used] = await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_in - qty_remaining), 0) as q from stock_layers where source_document_id = ${doc.id} and business_id = ${bid}`);
  if (new Decimal(used?.q ?? 0).gt(0)) throw new AppError("Some of this purchase's stock is already sold or sent back — the deal can't be undone now");
  if (deal.paymentId) {
    const [p] = await tx.select().from(s.payments).where(eq(s.payments.id, deal.paymentId));
    if (p && !p.deletedAt) {
      await assertOpenPeriod(tx, bid, p.paidAt);
      await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, p.id));
      await tx.update(s.payments).set({ deletedAt: new Date() }).where(eq(s.payments.id, p.id));
      await refreshPaid(tx, doc.id);
    }
  }
  const stakes = await tx.select().from(s.investmentStakes).where(eq(s.investmentStakes.dealId, deal.id));
  const invs = await tx.select().from(s.investors).where(inArray(s.investors.id, stakes.map((x) => x.investorId))).orderBy(s.investors.id).for("update");
  for (const st of stakes) {
    const inv = invs.find((i) => i.id === st.investorId)!;
    const locked = new Decimal(inv.lockedAmount).plus(st.fromLocked);
    await tx.update(s.investors).set({ lockedAmount: locked.toFixed(4), investedAmount: Decimal.max(new Decimal(inv.investedAmount).minus(st.amount), 0).toFixed(4), updatedAt: new Date() }).where(eq(s.investors.id, inv.id));
    await tx.insert(s.investorEntries).values({ businessId: bid, investorId: inv.id, kind: "capital_return", amount: st.amount, lockedAfter: locked.toFixed(4), dealId: deal.id, note: `${deal.dealNo} undone${input.reason ? ` — ${input.reason}` : ""}`, createdBy: session.user.id });
  }
  await tx.update(s.investmentDeals).set({ status: "cancelled", cancelledAt: new Date() }).where(eq(s.investmentDeals.id, deal.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "investment_deal", entityId: deal.id, action: "cancelled", changes: { reason: input.reason, purchase: doc.id } });
  return { id: deal.id, purchaseId: doc.id };
}

/** The live deal on a purchase — its payment can't be removed on its own, and the total can't drop below it. */
export async function liveDealOf(db: Tx, purchaseId: number) {
  const [d] = await db.select().from(s.investmentDeals).where(and(eq(s.investmentDeals.purchaseId, purchaseId), sql`${s.investmentDeals.status} <> 'cancelled'`));
  return d ?? null;
}

// ---------- reading ----------

export type InvestCandidate = { id: number; name: string; mobile: string; defaultSharePct: string; locked: string; free: string; available: string };

/** Active investors with money to put in: locked first, then free (wallet − in deals). */
export async function investCandidates(db: Tx, session: Session): Promise<InvestCandidate[]> {
  const rows = await db.select({ inv: s.investors, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.investors)
    .innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(and(eq(s.investors.businessId, session.business!.id), eq(s.investors.status, "active"))).orderBy(s.contacts.displayName);
  const out: InvestCandidate[] = [];
  for (const r of rows) {
    const wallet = await walletBalance(db, r.inv.contactId, "customer");
    const avail = availableOf(wallet, r.inv);
    if (avail.lte(0.005)) continue;
    const locked = Decimal.min(new Decimal(r.inv.lockedAmount), avail);
    out.push({ id: r.inv.id, name: r.name, mobile: r.mobile, defaultSharePct: new Decimal(r.inv.defaultSharePct).toString(), locked: locked.toFixed(2), free: avail.minus(locked).toFixed(2), available: avail.toFixed(2) });
  }
  return out;
}

export type DealView = { id: number; dealNo: string; status: s.DealStatus; total: string; paymentId: number | null; purchaseId: number; purchaseNo: string | null; purchaseTotal: string; createdAt: string;
  stakes: Array<{ investorId: number; name: string; amount: string; sharePct: string; stakePct: string }> };

async function dealsWhere(db: Tx, bid: number, where: ReturnType<typeof sql>): Promise<DealView[]> {
  const rows = await db.execute<{ id: number; deal_no: string; status: s.DealStatus; investor_total: string; purchase_id: number; doc_no: string | null; grand_total: string; created_at: string; payment_id: number | null }>(sql`
    select d.id, d.deal_no, d.status, d.investor_total, d.payment_id, d.purchase_id, p.doc_no, p.grand_total, d.created_at
    from investment_deals d join documents p on p.id = d.purchase_id where d.business_id = ${bid} and ${where} order by d.id desc limit 200`);
  if (!rows.length) return [];
  const stakes = await db.execute<{ deal_id: number; investor_id: number; name: string; amount: string; share_pct: string }>(sql`
    select st.deal_id, st.investor_id, c.display_name as name, st.amount, st.share_pct from investment_stakes st
    join investors i on i.id = st.investor_id join contacts c on c.id = i.contact_id
    where st.deal_id in ${rows.map((r) => Number(r.id))} order by st.id`);
  return rows.map((r) => ({
    id: Number(r.id), dealNo: r.deal_no, status: r.status, total: new Decimal(r.investor_total).toFixed(2), paymentId: r.payment_id == null ? null : Number(r.payment_id), purchaseId: Number(r.purchase_id), purchaseNo: r.doc_no,
    purchaseTotal: new Decimal(r.grand_total).toFixed(2), createdAt: new Date(r.created_at).toISOString(),
    stakes: stakes.filter((x) => Number(x.deal_id) === Number(r.id)).map((x) => ({
      investorId: Number(x.investor_id), name: x.name, amount: new Decimal(x.amount).toFixed(2), sharePct: new Decimal(x.share_pct).toString(),
      stakePct: new Decimal(r.grand_total).gt(0) ? new Decimal(x.amount).div(r.grand_total).mul(100).toFixed(2) : "0.00",
    })),
  }));
}

export async function purchaseDeals(db: Tx, session: Session, purchaseId: number) {
  return dealsWhere(db, session.business!.id, sql`d.purchase_id = ${purchaseId}`);
}

export async function investorDeals(db: Tx, session: Session, investorId: number) {
  return dealsWhere(db, session.business!.id, sql`exists (select 1 from investment_stakes st where st.deal_id = d.id and st.investor_id = ${investorId})`);
}

