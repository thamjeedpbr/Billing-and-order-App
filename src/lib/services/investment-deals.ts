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
import { createExpenseTx } from "./expense-post";
import { openRegisterFor } from "./register";
import { atLocalDate } from "@/lib/dates";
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
  /** how the investors' part is paid to the supplier, and the account that holds the investors' money — left out, it is
   *  where their money came in (heldInFor): the method and account most of their wallet top-ups were received into */
  paymentMethodId: optInt.default(null),
  accountId: optInt.default(null),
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
  // the investors are paid back from the sales of this purchase's batches: every item on it must go into stock
  const items = await tx.execute<{ name: string; tracked: boolean }>(sql`select distinct p.name, p.manage_stock tracked from document_lines dl join products p on p.id = dl.product_id
    where dl.document_id = ${doc.id} and coalesce(p.sku, '') not like 'CUSTOM-%' and coalesce(p.sku, '') not like 'SVC-%'`);
  const untracked = items.filter((x) => !x.tracked).map((x) => x.name);
  if (untracked.length) throw new AppError(`${untracked.join(", ")} ${untracked.length === 1 ? "doesn't" : "don't"} track stock, so its sales can't pay the investors back. Turn on "Track stock for this product" first.`, "stakes");
  if (!items.length) throw new AppError("Nothing on this purchase goes into stock, so investors can't pay for it", "stakes");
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

  // the supplier is paid: the investors' part from the account their money came into (unless one is named), the rest
  // from the business's own. Several investors: the account that holds most of what they put in.
  let from = input.paymentMethodId ? { methodId: input.paymentMethodId, accountId: input.accountId } : null;
  if (!from) {
    const held = await heldInByContact(tx, bid, plan.map((p) => p.inv.contactId));
    const weight = new Map<string, { methodId: number; accountId: number | null; amount: Decimal }>();
    for (const p of plan) { const h = held.get(p.inv.contactId); if (!h) continue; const k = `${h.methodId}:${h.accountId}`; const w = weight.get(k); weight.set(k, { methodId: h.methodId, accountId: h.accountId, amount: (w?.amount ?? new Decimal(0)).plus(p.amount) }); }
    const best = [...weight.values()].sort((a, b) => b.amount.comparedTo(a.amount))[0];
    if (!best) throw new AppError("Pick the account that holds the investors' money", "paymentMethodId");
    from = { methodId: best.methodId, accountId: best.accountId };
  }
  const paymentId = await payPurchaseTx(tx, session, doc.id, { amount: total.toNumber(), paymentMethodId: from.methodId, accountId: from.accountId, referenceNo: input.referenceNo, paidAt: input.paidAt, note: input.note ?? "Investors' money" }, { anyBranch: true });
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
      await assertOpenPeriod(tx, bid, p.paidAt, { id: p.locationId, existing: true });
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

/** Where an investor's money came in: the method + account most of their money was received into (no refunds). */
export type HeldIn = { methodId: number; accountId: number | null; label: string };
export type InvestCandidate = { id: number; name: string; mobile: string; defaultSharePct: string; locked: string; free: string; available: string; heldIn: HeldIn | null };

/**
 * For each contact, the method + account that holds most of their money now: what came in there (wallet top-ups and
 * other money in), less what was handed back from it and what open deals already paid out of it for them.
 */
async function heldInByContact(db: Tx, bid: number, contactIds: number[]): Promise<Map<number, HeldIn & { amount: Decimal }>> {
  const out = new Map<number, HeldIn & { amount: Decimal }>();
  if (!contactIds.length) return out;
  const ids = sql`(${sql.join(contactIds.map((c) => sql`${c}`), sql`, `)})`;
  const rows = await db.execute<{ contact_id: number; method_id: number; account_id: number | null; label: string; amount: string }>(sql`
    with m as (
      select p.contact_id, p.payment_method_id, p.account_id, case when p.direction = 'in' and not p.is_refund then p.amount else -p.amount end as amount
        from payments p
       where p.business_id = ${bid} and p.contact_id in ${ids} and p.deleted_at is null and p.purpose <> 'deposit'
         and ((p.direction = 'in' and not p.is_refund) or (p.direction = 'out' and p.is_refund))
      union all
      select i.contact_id, dp.payment_method_id, dp.account_id, -st.amount
        from investment_stakes st join investment_deals d on d.id = st.deal_id and d.status = 'open'
        join payments dp on dp.id = d.payment_id join investors i on i.id = st.investor_id
       where d.business_id = ${bid} and i.contact_id in ${ids}
    )
    select m.contact_id, m.payment_method_id as method_id, m.account_id, coalesce(acc.name, pm.name) as label, sum(m.amount) as amount
      from m join payment_methods pm on pm.id = m.payment_method_id left join payment_accounts acc on acc.id = m.account_id
     where pm.kind <> 'credit'
     group by 1, 2, 3, 4 having sum(m.amount) > 0.005 order by 1, 5 desc`);
  for (const r of rows) {
    const c = Number(r.contact_id);
    if (!out.has(c)) out.set(c, { methodId: Number(r.method_id), accountId: r.account_id == null ? null : Number(r.account_id), label: r.label, amount: new Decimal(r.amount) });
  }
  return out;
}

/** Active investors with money to put in: locked first, then free (wallet − in deals). */
export async function investCandidates(db: Tx, session: Session): Promise<InvestCandidate[]> {
  const rows = await db.select({ inv: s.investors, name: s.contacts.displayName, mobile: s.contacts.mobile }).from(s.investors)
    .innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(and(eq(s.investors.businessId, session.business!.id), eq(s.investors.status, "active"))).orderBy(s.contacts.displayName);
  const held = await heldInByContact(db, session.business!.id, rows.map((r) => r.inv.contactId));
  const out: InvestCandidate[] = [];
  for (const r of rows) {
    const wallet = await walletBalance(db, r.inv.contactId, "customer");
    const avail = availableOf(wallet, r.inv);
    if (avail.lte(0.005)) continue;
    const locked = Decimal.min(new Decimal(r.inv.lockedAmount), avail);
    const h = held.get(r.inv.contactId);
    out.push({ id: r.inv.id, name: r.name, mobile: r.mobile, defaultSharePct: new Decimal(r.inv.defaultSharePct).toString(), locked: locked.toFixed(2), free: avail.minus(locked).toFixed(2), available: avail.toFixed(2), heldIn: h ? { methodId: h.methodId, accountId: h.accountId, label: h.label } : null });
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

// ---------- Phase 3: profit when the stock sells, and settlement ----------

/**
 * What a deal's stock has done so far, worked out live from the sales of its batches (the purchase's stock layers):
 * every final sale line that took units from them (`stock_layer_allocations`, net of what came back on returns — a
 * cancelled bill's allocations are gone). Sales are as the profit report counts them: units × price before tax, less the
 * bill discount's share; cost is the batch cost frozen on the allocation. Investors don't share losses (open question
 * 1): with no profit they get none, and their capital still comes back in full.
 */
export type DealStakeMoney = { investorId: number; amount: string; sharePct: string; stake: string; profit: string };
export type DealMoney = { unitsIn: string; unitsLeft: string; unitsSold: string; cost: string; sales: string; profit: string; owner: string; stakes: DealStakeMoney[]; allSold: boolean };

export const SALE_NET = sql`(dl.unit_price_exc / nullif(dl.unit_multiplier, 0)) * (1 - coalesce(
  (d.discount_amount - case when d.discount_amount > 0 then greatest(coalesce((select sum(x.quantity * x.unit_tax) from document_lines x where x.document_id = d.id), 0) - d.tax_amount, 0) else 0 end)
  / nullif((select sum(x.quantity * x.unit_price_exc) from document_lines x where x.document_id = d.id), 0), 0))`;

async function stockOfPurchase(db: Tx, bid: number, purchaseId: number) {
  const [r] = await db.execute<{ units_in: string; units_left: string; units_sold: string; cost: string; sales: string }>(sql`
    with lay as (select id, qty_in, qty_remaining from stock_layers where business_id = ${bid} and source_document_id = ${purchaseId}),
    sold as (
      select (a.quantity - a.qty_returned) as q, a.unit_cost, ${SALE_NET} as net
      from stock_layer_allocations a join lay on lay.id = a.layer_id
      join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
      where d.type = 'sale' and d.status = 'final' and a.quantity - a.qty_returned > 0)
    select (select coalesce(sum(qty_in), 0) from lay) as units_in, (select coalesce(sum(qty_remaining), 0) from lay) as units_left,
      coalesce(sum(q), 0) as units_sold, coalesce(sum(q * unit_cost), 0) as cost, coalesce(sum(q * coalesce(net, 0)), 0) as sales from sold`);
  return r!;
}

/** What the Settle window needs: each investor's name, capital and profit so far, whether all is sold. */
export async function settleView(db: Tx, session: Session, dealId: number) {
  const m = await dealMoney(db, session, dealId); if (!m) return null;
  const names = await db.select({ id: s.investors.id, name: s.contacts.displayName }).from(s.investors).innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(and(eq(s.investors.businessId, session.business!.id), inArray(s.investors.id, m.stakes.map((x) => x.investorId))));
  return { allSold: m.allSold, toInvestors: m.stakes.reduce((a, x) => a.plus(x.profit), new Decimal(0)).toFixed(2),
    stakes: m.stakes.map((x) => ({ investorId: x.investorId, name: names.find((n) => n.id === x.investorId)?.name ?? "", amount: x.amount, profit: x.profit })) };
}

/** Split a profit between the stakes: each stake = amount / purchase total, at its profit %. */
export function splitProfit(profit: Decimal, purchaseTotal: Decimal, stakes: Array<{ investorId: number; amount: string; sharePct: string }>) {
  const pos = Decimal.max(profit, 0);
  const out = stakes.map((x) => {
    const stake = purchaseTotal.gt(0) ? new Decimal(x.amount).div(purchaseTotal) : new Decimal(0);
    return { investorId: x.investorId, amount: new Decimal(x.amount).toFixed(2), sharePct: new Decimal(x.sharePct).toString(), stake: stake.mul(100).toFixed(2), profit: pos.mul(stake).mul(x.sharePct).div(100).toDecimalPlaces(2) };
  });
  const toInvestors = out.reduce((a, x) => a.plus(x.profit), new Decimal(0));
  return { stakes: out.map((x) => ({ ...x, profit: x.profit.toFixed(2) })), owner: profit.minus(toInvestors).toFixed(2) };
}

export async function dealMoney(db: Tx, session: Session, dealId: number): Promise<DealMoney | null> {
  const bid = session.business!.id;
  const [deal] = await db.select().from(s.investmentDeals).where(and(eq(s.investmentDeals.id, dealId), eq(s.investmentDeals.businessId, bid)));
  if (!deal) return null;
  const [doc] = await db.select({ grandTotal: s.documents.grandTotal }).from(s.documents).where(eq(s.documents.id, deal.purchaseId));
  const stakes = await db.select().from(s.investmentStakes).where(eq(s.investmentStakes.dealId, deal.id)).orderBy(s.investmentStakes.id);
  const st = await stockOfPurchase(db, bid, deal.purchaseId);
  if (deal.status === "settled") {
    // frozen at settlement
    const total = new Decimal(doc?.grandTotal ?? 0);
    return { unitsIn: new Decimal(st.units_in).toString(), unitsLeft: new Decimal(st.units_left).toString(), unitsSold: new Decimal(deal.settledUnits ?? 0).toString(),
      cost: new Decimal(deal.settledCost ?? 0).toFixed(2), sales: new Decimal(deal.settledSales ?? 0).toFixed(2), profit: new Decimal(deal.settledProfit ?? 0).toFixed(2), owner: new Decimal(deal.ownerProfit ?? 0).toFixed(2),
      stakes: stakes.map((x) => ({ investorId: x.investorId, amount: new Decimal(x.amount).toFixed(2), sharePct: new Decimal(x.sharePct).toString(), stake: total.gt(0) ? new Decimal(x.amount).div(total).mul(100).toFixed(2) : "0.00", profit: new Decimal(x.profitAmount).toFixed(2) })),
      allSold: new Decimal(st.units_left).lte(0) };
  }
  const profit = new Decimal(st.sales).minus(st.cost).toDecimalPlaces(2);
  const split = splitProfit(profit, new Decimal(doc?.grandTotal ?? 0), stakes);
  return { unitsIn: new Decimal(st.units_in).toString(), unitsLeft: new Decimal(st.units_left).toString(), unitsSold: new Decimal(st.units_sold).toString(),
    cost: new Decimal(st.cost).toFixed(2), sales: new Decimal(st.sales).toFixed(2), profit: profit.toFixed(2), owner: split.owner, stakes: split.stakes,
    allSold: new Decimal(st.units_in).gt(0) && new Decimal(st.units_left).lte(0) };
}

const PROFIT_HEAD = "Investors' profit share";

/** The expense head the investors' profit is booked to — made the first time it is needed. */
async function profitHead(tx: Tx, bid: number) {
  const [h] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories)
    .where(and(eq(s.expenseCategories.businessId, bid), sql`lower(${s.expenseCategories.name}) = lower(${PROFIT_HEAD})`, sql`${s.expenseCategories.deletedAt} is null`)).limit(1);
  if (h) return h.id;
  const [n] = await tx.insert(s.expenseCategories).values({ businessId: bid, name: PROFIT_HEAD }).returning({ id: s.expenseCategories.id });
  return n!.id;
}

/**
 * Settle a deal: when its stock has sold (or now — "Settle now" leaves whatever is unsold to the shop at cost, open
 * question 3). Each investor's capital comes back (the part that was locked goes back to locked, the rest is free; it
 * never left the wallet) and their share of the profit is paid into the wallet. The profit is booked like this, on the
 * account that holds the investors' money: an expense "Investors' profit share" paid from it, and the same amount paid
 * in to the investor's wallet — the account nets to nothing, the books show the expense, and the investor's statement
 * shows one "Investment profit" line. The figures are frozen on the deal.
 */
/**
 * What happens to each investor's money at settlement: `keep` — back into their wallet as it was (what came from
 * locked is locked again, ready for the next deal), the profit free; `free` — all of it free in the wallet; `pay` — the
 * capital and the profit are handed to them now (one refund payment from the account chosen), so it leaves the wallet.
 */
export type SettleMode = "keep" | "free" | "pay";
export const settleSchema = z.object({
  id: z.coerce.number().int(), paidAt: z.string().min(1),
  /** per investor; an investor not listed keeps it in the wallet */
  modes: z.array(z.object({ investorId: z.coerce.number().int(), mode: z.enum(["keep", "free", "pay"]) })).default([]),
  /** how a pay-out is paid; empty = from the account that holds the investors' money */
  paymentMethodId: optInt.default(null), accountId: optInt.default(null), referenceNo: z.string().trim().nullable().default(null),
});
export type SettleInput = z.input<typeof settleSchema>;

export async function settleDealTx(tx: Tx, session: Session, raw: SettleInput) {
  const input = settleSchema.parse(raw);
  assertServerSession(session);
  const bid = session.business!.id;
  const [deal] = await tx.select().from(s.investmentDeals).where(and(eq(s.investmentDeals.id, input.id), eq(s.investmentDeals.businessId, bid))).for("update");
  if (!deal) throw new AppError("Deal not found");
  if (deal.status !== "open") throw new AppError(`This deal is ${deal.status === "cancelled" ? "undone" : "already settled"}`);
  const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, deal.purchaseId)).for("update");
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Deal not found");
  const [pay] = deal.paymentId ? await tx.select().from(s.payments).where(eq(s.payments.id, deal.paymentId)) : [];
  if (!pay) throw new AppError("The investors' payment of this deal is missing — undo the deal instead");

  const st = await stockOfPurchase(tx, bid, deal.purchaseId);
  const profit = new Decimal(st.sales).minus(st.cost).toDecimalPlaces(2);
  const stakes = await tx.select().from(s.investmentStakes).where(eq(s.investmentStakes.dealId, deal.id)).orderBy(s.investmentStakes.id);
  const split = splitProfit(profit, new Decimal(doc.grandTotal), stakes);
  const invs = await tx.select({ inv: s.investors, name: s.contacts.displayName }).from(s.investors).innerJoin(s.contacts, eq(s.contacts.id, s.investors.contactId))
    .where(inArray(s.investors.id, stakes.map((x) => x.investorId))).orderBy(s.investors.id).for("update", { of: s.investors });
  const head = split.stakes.some((x) => new Decimal(x.profit).gt(0)) ? await profitHead(tx, bid) : null;
  const at = atLocalDate(input.paidAt, session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at, { id: doc.locationId });
  // the expense takes the cash out of the cashier's open register; the wallet payment puts it back in the same one
  const reg = await openRegisterFor(tx, session.user.id);

  for (const x of stakes) {
    const r = invs.find((i) => i.inv.id === x.investorId)!;
    const cut = new Decimal(split.stakes.find((y) => y.investorId === x.investorId)!.profit);
    const mode: SettleMode = input.modes.find((m) => m.investorId === x.investorId)?.mode ?? "keep";
    // keep: what came from locked goes back to locked; free / pay: it all comes back free (pay then hands it over)
    const locked = new Decimal(r.inv.lockedAmount).plus(mode === "keep" ? x.fromLocked : 0);
    await tx.update(s.investors).set({ lockedAmount: locked.toFixed(4), investedAmount: Decimal.max(new Decimal(r.inv.investedAmount).minus(x.amount), 0).toFixed(4), updatedAt: new Date() }).where(eq(s.investors.id, r.inv.id));
    // one settlement, in order on the statement: the capital back, the profit in, then (pay) the return handed over
    await tx.insert(s.investorEntries).values({ businessId: bid, investorId: r.inv.id, kind: "capital_return", amount: x.amount, lockedAfter: locked.toFixed(4), dealId: deal.id, note: `${deal.dealNo} settled`, createdBy: session.user.id, createdAt: at });
    let paymentId: number | null = null, expenseId: number | null = null;
    if (cut.gt(0)) {
      const label = `Investment profit — ${deal.dealNo}`;
      const e = await createExpenseTx(tx, session, { expenseCategoryId: head!, locationId: doc.locationId ?? session.user.defaultLocationId!, docDate: input.paidAt, amount: cut.toNumber(), taxAmount: 0,
        contactId: null, expenseForUserId: null, referenceNo: deal.dealNo, notes: `${r.name} · ${label}`, payNow: true, paymentMethodId: pay.paymentMethodId, accountId: pay.accountId, paymentRef: deal.dealNo, meta: { investmentDealId: deal.id } }, { authorisedBy: "investments.settle" });
      expenseId = e.id;
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: r.inv.contactId, direction: "in", paymentMethodId: pay.paymentMethodId, accountId: pay.accountId,
        amount: cut.toFixed(4), paidAt: new Date(at.getTime() + 1), referenceNo: deal.dealNo, note: label, refType: "investment_deal", refId: deal.id, cashRegisterId: reg?.id ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
      paymentId = p!.id;
      await tx.insert(s.investorEntries).values({ businessId: bid, investorId: r.inv.id, kind: "profit", amount: cut.toFixed(4), lockedAfter: locked.toFixed(4), dealId: deal.id, note: label, createdBy: session.user.id, createdAt: new Date(at.getTime() + 1) });
    }
    await tx.update(s.investmentStakes).set({ profitAmount: cut.toFixed(4), profitPaymentId: paymentId, profitExpenseId: expenseId }).where(eq(s.investmentStakes.id, x.id));
    if (mode === "pay") {
      // the investment return handed over: capital + profit, one refund out of the wallet (their contact statement shows it)
      const out = new Decimal(x.amount).plus(cut).toDecimalPlaces(2);
      const methodId = input.paymentMethodId ?? pay.paymentMethodId, accountId = input.paymentMethodId ? input.accountId : pay.accountId;
      const note = `Investment return paid — ${deal.dealNo} · capital ${new Decimal(x.amount).toFixed(2)}${cut.gt(0) ? ` + profit ${cut.toFixed(2)}` : ""}`;
      const [o] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: r.inv.contactId, direction: "out", isRefund: true, paymentMethodId: methodId, accountId,
        amount: out.toFixed(4), paidAt: new Date(at.getTime() + 2), referenceNo: input.referenceNo || deal.dealNo, note, refType: "investment_deal", refId: deal.id, cashRegisterId: reg?.id ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
      await tx.insert(s.investorEntries).values({ businessId: bid, investorId: r.inv.id, kind: "payout", amount: out.toFixed(4), lockedAfter: locked.toFixed(4), dealId: deal.id, note, createdBy: session.user.id, createdAt: new Date(at.getTime() + 2) });
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: o!.id, action: "investment_payout", changes: { deal: deal.id, investor: r.inv.id, amount: out.toFixed(2) } });
    }
  }
  await tx.update(s.investmentDeals).set({ status: "settled", settledAt: new Date(), settledUnits: st.units_sold, settledCost: new Decimal(st.cost).toFixed(4), settledSales: new Decimal(st.sales).toFixed(4), settledProfit: profit.toFixed(4), ownerProfit: new Decimal(split.owner).toFixed(4) }).where(eq(s.investmentDeals.id, deal.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "investment_deal", entityId: deal.id, action: "settled", changes: { profit: profit.toFixed(2), owner: split.owner, stakes: split.stakes.map((x) => ({ investor: x.investorId, profit: x.profit })), unitsLeft: st.units_left } });
  return { id: deal.id, dealNo: deal.dealNo, purchaseId: doc.id, paidOut: input.modes.filter((m) => m.mode === "pay").length, profit: profit.toFixed(2), toInvestors: split.stakes.reduce((a, x) => a.plus(x.profit), new Decimal(0)).toFixed(2), owner: split.owner, investorIds: stakes.map((x) => x.investorId), contactIds: invs.map((i) => i.inv.contactId) };
}
