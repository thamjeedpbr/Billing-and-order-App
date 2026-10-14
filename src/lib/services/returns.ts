"use server";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action } from "@/lib/actions";
import { cancelReturnTx } from "./return-post";

/**
 * Sales returns (credit notes) and purchase returns (debit notes) as one list each — modules/returns.md. Item returns
 * hang off their invoice / purchase (`parent_id`); money-only notes (ledger.ts) have no parent. "Settled" = refunded or
 * set against a bill (`paid_total`, see refreshPaid); the rest is the contact's open credit.
 */
export type ReturnKind = "sale_return" | "purchase_return";
export type ReturnListQuery = { search?: string; from?: string; to?: string; open?: string; page?: number; pageSize?: number };
/** Spelled out: inferring it through the aliased self-join and the list/table chain costs tsc gigabytes. */
export type ReturnRow = {
  id: number; docNo: string | null; docDate: Date; status: string; grandTotal: string; paidTotal: string; notes: string | null;
  parentId: number | null; parentNo: string | null; contactId: number | null; contact: string | null; mobile: string | null; location: string | null; by: string | null;
  applied: string; items: string | null;
};

export async function listReturns(session: Session, type: ReturnKind, q: ReturnListQuery): Promise<{ rows: ReturnRow[]; total: number; page: number; pageSize: number; kpi: { value: string; open: string } }> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const parent = alias(s.documents, "parent");
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, type), sql`${s.documents.status} <> 'draft'`];
  if (type === "sale_return" && !can(session, "sale.view_all")) conds.push(eq(s.documents.createdBy, session.user.id));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.open === "open") conds.push(sql`${s.documents.status} = 'final' and ${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`);
  else if (q.open === "settled") conds.push(sql`${s.documents.status} = 'final' and ${s.documents.grandTotal} - ${s.documents.paidTotal} <= 0.005`);
  else if (q.open === "cancelled") conds.push(eq(s.documents.status, "cancelled"));
  if (q.from) conds.push(sql`${s.documents.docDate} >= ${q.from}::date`);
  if (q.to) conds.push(sql`${s.documents.docDate} < (${q.to}::date + 1)`);
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(parent.docNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`))!);
  const where = and(...conds);
  const rows: ReturnRow[] = await db.select({
    id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, notes: s.documents.notes,
    parentId: s.documents.parentId, parentNo: parent.docNo, contactId: s.documents.contactId, contact: s.contacts.displayName, mobile: s.contacts.mobile, location: s.locations.name, by: s.users.firstName,
    // how the value went: money handed back vs set against the bill (the rest is open credit)
    applied: sql<string>`coalesce((${s.documents.meta}->>'creditApplied')::numeric, 0)`,
    items: sql<string | null>`(select string_agg(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end) || ' ' || trim(to_char(dl.quantity, 'FM999999990.###')), ', ' order by dl.line_no) from (select * from document_lines where document_id = ${s.documents.id} order by line_no limit 4) dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id)`,
  }).from(s.documents)
    .leftJoin(parent, eq(parent.id, s.documents.parentId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
    .leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(desc(s.documents.docDate), desc(s.documents.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [agg] = await db.select({ n: sql<number>`count(*)`, total: sql<string>`coalesce(sum(${s.documents.grandTotal}) filter (where ${s.documents.status} = 'final'), 0)`, open: sql<string>`coalesce(sum(greatest(${s.documents.grandTotal} - ${s.documents.paidTotal}, 0)) filter (where ${s.documents.status} = 'final'), 0)` })
    .from(s.documents).leftJoin(parent, eq(parent.id, s.documents.parentId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
  return { rows, total: Number(agg?.n ?? 0), page, pageSize, kpi: { value: agg?.total ?? "0", open: agg?.open ?? "0" } };
}

const cancelSchema = z.object({ id: z.coerce.number().int(), reason: z.string().trim().nullable().default(null) });
function revalidateReturn(kind: ReturnKind, parentId: number | null, contactId: number | null) {
  const base = kind === "sale_return" ? "/sales" : "/purchases";
  revalidatePath(`${base}/returns`); revalidatePath(base); revalidatePath("/inventory/stock");
  if (parentId) revalidatePath(`${base}/${parentId}`);
  if (contactId) revalidatePath(`/contacts/${contactId}`);
}
/** Cancel a credit note: stock out again, refund voided, the invoice is due again (return-post.ts). */
export const cancelSaleReturn = action({
  schema: cancelSchema, permission: "sale.return.delete",
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => cancelReturnTx(tx, session, id, "sale_return", reason));
    revalidateReturn("sale_return", r.parentId, r.contactId);
    return { id };
  },
});
/** Cancel a debit note: stock back in, refund voided, the purchase is owed again. */
export const cancelPurchaseReturn = action({
  schema: cancelSchema, permission: "purchase.return.delete",
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => cancelReturnTx(tx, session, id, "purchase_return", reason));
    revalidateReturn("purchase_return", r.parentId, r.contactId);
    return { id };
  },
});
