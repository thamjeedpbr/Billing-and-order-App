"use server";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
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
  schema: lockSchema, permission: "investments.lock",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => moveLockTx(tx, session, input, "unlock"));
    refresh(input.id);
    return r;
  },
});
