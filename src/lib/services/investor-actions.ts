"use server";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { linkBusiness, publicToken } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { assertAccountsMine } from "@/lib/auth/locations";
import { action } from "@/lib/actions";
import { can, ForbiddenError, requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
import { dealSchema, investCandidates, payWithInvestorsTx, settleDealTx, settleSchema, undoDealTx, type InvestCandidate } from "./investment-deals";
import { z } from "zod";
import { createInvestorTx, investorEditSchema, investorSchema, listInvestors, lockSchema, moveLockTx, updateInvestorTx, type InvestorListQuery } from "./investors";

/** modules/investments.md Phase 1 — the investor screens' actions (services/investors.ts does the work). */

const refresh = (id?: number, contactId?: number) => {
  revalidatePath("/investments/investors");
  if (id) revalidatePath(`/investments/investors/${id}`);
  if (contactId) revalidatePath(`/contacts/${contactId}`);
};

export async function investorsPage(q: InvestorListQuery, page: number) {
  const session = await requirePermission("investments.view");
  return listInvestors(await getDb(), session, { ...q, page, pageSize: PAGE_SIZE });
}

/** Customers who can become investors: by name or mobile, not the walk-in, not one already. */
export async function investorCandidates(q: string): Promise<Array<{ id: number; name: string; mobile: string }>> {
  const session = await requirePermission("investments.manage");
  const term = `%${String(q ?? "").trim().toLowerCase().slice(0, 80)}%`;
  const rows = await (await getDb()).execute<{ id: number; name: string; mobile: string }>(sql`
    select c.id, c.display_name as name, c.mobile from contacts c
    where c.business_id = ${session.business!.id} and c.deleted_at is null and not c.is_default and c.kind in ('customer','both')
      and not exists (select 1 from investors i where i.contact_id = c.id)
      and (lower(c.display_name) like ${term} or c.mobile like ${term})
    order by lower(c.display_name) limit 20`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, mobile: r.mobile }));
}

export const createInvestor = action({
  schema: investorSchema, permission: "investments.manage",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => createInvestorTx(tx, session, input));
    refresh(r.id, input.contactId);
    return r;
  },
});

export const updateInvestor = action({
  schema: investorEditSchema, permission: "investments.manage",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => updateInvestorTx(tx, session, input));
    refresh(r.id);
    return r;
  },
});

export const lockInvestorMoney = action({
  schema: lockSchema, permission: "investments.lock",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => moveLockTx(tx, session, input, "lock"));
    refresh(input.id);
    return r;
  },
});

export const unlockInvestorMoney = action({
  schema: lockSchema, permission: "investments.unlock",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => moveLockTx(tx, session, input, "unlock"));
    refresh(input.id);
    return r;
  },
});

// ---------- Phase 2: pay a purchase with investors' money ----------

/** Investors who can put money into a purchase (the "Pay with investors" modal). */
export async function investCandidatesAction(): Promise<InvestCandidate[]> {
  const session = await requirePermission("investments.invest");
  return investCandidates(await getDb(), session);
}

const refreshDeal = (purchaseId: number, investorIds: number[]) => {
  revalidatePath(`/purchases/${purchaseId}`); revalidatePath("/purchases"); revalidatePath("/investments/investors");
  for (const i of investorIds) revalidatePath(`/investments/investors/${i}`);
};

export const payPurchaseWithInvestors = action({
  schema: dealSchema, permission: "investments.invest",
  run: async (input, session) => {
    // it pays the supplier too: the purchase payment right is needed as well
    if (!(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))) throw new ForbiddenError("purchase.add_payment");
    const db = await getDb();
    const r = await db.transaction((tx) => payWithInvestorsTx(tx, session, input));
    refreshDeal(input.purchaseId, input.stakes.map((x) => x.investorId));
    return r;
  },
});

export const undoInvestment = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().max(200).nullable().default(null) }), permission: "investments.undo",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => undoDealTx(tx, session, input));
    refreshDeal(r.purchaseId, []);
    return r;
  },
});

// ---------- Phase 3: settle a deal ----------

/**
 * Settle a deal: each investor's capital comes back and their share of the profit is paid — kept in the wallet (locked
 * as it was, or free) or handed to them now ("pay", also needs payment.refund). The figures are frozen on the deal.
 */
export const settleInvestment = action({
  schema: settleSchema.extend({ paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date") }), permission: "investments.settle",
  run: async (input, session) => {
    if (input.modes.some((m) => m.mode === "pay") && !can(session, "payment.refund")) throw new ForbiddenError("payment.refund");
    const db = await getDb();
    const r = await db.transaction(async (tx) => {
      if (input.paymentMethodId) {
        const [m] = await tx.select({ kind: s.paymentMethods.kind }).from(s.paymentMethods).where(and(eq(s.paymentMethods.id, input.paymentMethodId), eq(s.paymentMethods.businessId, session.business!.id)));
        if (!m) throw new AppError("Payment method not found", "paymentMethodId");
        if (m.kind === "credit") throw new AppError("'Credit' is not money — pick cash, bank, UPI…", "paymentMethodId");
      }
      if (input.accountId) await assertAccountsMine(tx, session, [input.accountId]);
      return settleDealTx(tx, session, input);
    });
    refreshDeal(r.purchaseId, r.investorIds);
    revalidatePath("/expenses"); revalidatePath("/investments");
    for (const id of r.contactIds) revalidatePath(`/contacts/${id}`);
    return { dealNo: r.dealNo, profit: r.profit, toInvestors: r.toInvestors, owner: r.owner, paidOut: r.paidOut };
  },
});

// ---------- Phase 5: the investor's read-only statement link ----------

/** Make (or, with rotate, replace) the investor's `/iv/<token>` link. Rotating makes every older link stop working. */
export const ensureInvestorLink = action({
  schema: z.object({ id: z.coerce.number().int(), rotate: z.boolean().default(false) }), permission: "investments.statement.share",
  run: async ({ id, rotate }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    const [inv] = await db.select({ id: s.investors.id, token: s.investors.publicToken }).from(s.investors).where(and(eq(s.investors.id, id), eq(s.investors.businessId, bid)));
    if (!inv) throw new AppError("Investor not found");
    let token = inv.token;
    if (!token || rotate) {
      token = publicToken(await linkBusiness(db, bid), ulid().toLowerCase());
      await db.update(s.investors).set({ publicToken: token, updatedAt: new Date() }).where(eq(s.investors.id, id));
      await logEvent(db, { businessId: bid, userId: session.user.id, entity: "investor", entityId: id, action: rotate ? "statement_link_rotated" : "statement_link_made" });
    }
    refresh(id);
    return { token };
  },
});
