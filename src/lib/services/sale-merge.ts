"use server";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { blockReason, canSee, mergeSalesTx, tzOf } from "./sale-merge-post";

/** Merge billed invoices of one customer into one (modules/sales.md §Merge invoices). The posting is in sale-merge-post.ts. */

export type MergeCandidate = { id: number; docNo: string | null; docDate: string; day: string; sameDay: boolean; grandTotal: string; paidTotal: string; lineCount: number; items: string | null; blocked: string | null };

/** The customer's other billed invoices at the same location (same day first, then the last 60 days) for the merge picker. */
export async function saleMergeCandidates(id: number) {
  const session = await requirePermission("sale.merge");
  const db = await getDb(); const bid = session.business!.id; const tz = tzOf(session);
  const [t] = await db.select({ d: s.documents, walkIn: s.contacts.isDefault, customer: s.contacts.displayName, day: sql<string>`to_char(${s.documents.docDate} at time zone ${tz}, 'YYYY-MM-DD')` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
    .where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")));
  if (!t || !canSee(session, t.d)) return null;
  const hasReturns = async (ids: number[]) => new Set(ids.length ? (await db.select({ p: s.documents.parentId }).from(s.documents)
    .where(and(inArray(s.documents.parentId, ids), eq(s.documents.type, "sale_return"), sql`${s.documents.status} <> 'cancelled'`))).map((r) => r.p!) : []);
  const target = { id: t.d.id, docNo: t.d.docNo, day: t.day, customer: t.customer, walkIn: t.walkIn ?? true, blocked: t.walkIn ? "A walk-in bill can't be merged — pick the customer on it first" : blockReason(t.d, (await hasReturns([t.d.id])).size > 0) };
  if (target.walkIn || !t.d.contactId) return { target, rows: [] as MergeCandidate[] };
  const rows = await db.select({
    d: s.documents, day: sql<string>`to_char(${s.documents.docDate} at time zone ${tz}, 'YYYY-MM-DD')`,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    items: sql<string | null>`(select string_agg(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end) || ' ' || trim(to_char(dl.quantity, 'FM999999990.###')), ', ' order by dl.line_no) from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id where dl.document_id = ${s.documents.id})`,
  }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"), eq(s.documents.contactId, t.d.contactId), eq(s.documents.locationId, t.d.locationId!),
      sql`${s.documents.id} <> ${id}`, sql`${s.documents.docDate} > ${t.d.docDate.toISOString()}::timestamptz - interval '60 days'`, sql`${s.documents.docDate} < ${t.d.docDate.toISOString()}::timestamptz + interval '60 days'`))
    .orderBy(sql`${s.documents.docDate} desc`).limit(100);
  const visible = rows.filter((r) => canSee(session, r.d));
  const returns = await hasReturns(visible.map((r) => r.d.id));
  return {
    target,
    rows: visible.map((r): MergeCandidate => ({
      id: r.d.id, docNo: r.d.docNo, docDate: r.d.docDate.toISOString(), day: r.day, sameDay: r.day === t.day, grandTotal: r.d.grandTotal, paidTotal: r.d.paidTotal, lineCount: Number(r.lineCount), items: r.items,
      blocked: (r.d.tripId ?? null) !== (t.d.tripId ?? null) ? "Billed on a different trip" : blockReason(r.d, returns.has(r.d.id)),
    })),
  };
}

export const mergeSales = action({
  schema: z.object({ id: z.coerce.number().int(), sourceIds: z.array(z.coerce.number().int()).min(1, "Pick at least one other invoice").max(50), allowOtherDates: z.boolean().default(false) }),
  permission: "sale.merge",
  run: async ({ id, sourceIds, allowOtherDates }, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => mergeSalesTx(tx, session, id, sourceIds, allowOtherDates));
    revalidatePath("/sales"); revalidatePath(`/sales/${id}`); r.sourceIds.forEach((x) => revalidatePath(`/sales/${x}`)); revalidatePath("/sales/orders");
    return r;
  },
});
