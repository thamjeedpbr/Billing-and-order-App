"use server";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { can, requireSession } from "@/lib/auth/session";

/**
 * Rate cell on sale / purchase lines: what this customer was billed (or what this supplier charged) for this item
 * before — newest first. The rate is the one typed on that line (`unit_price_before_discount`, in its own tax mode).
 */
export type PastRate = { date: string; docNo: string | null; docId: number; qty: string; unit: string | null; rate: string; discount: string | null };

export async function lastRatesAction(contactId: number, variationId: number, kind: "sale" | "purchase", limit = 8): Promise<PastRate[]> {
  const session = await requireSession();
  const perms = kind === "sale" ? ["sale.create", "sale.update", "sales_order.create"] : ["purchase.create", "purchase.update"];
  if (!perms.some((k) => can(session, k))) return [];
  if (!Number.isInteger(contactId) || !Number.isInteger(variationId) || contactId <= 0 || variationId <= 0) return [];
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<{ doc_date: string; doc_no: string | null; doc_id: number; quantity: string; unit: string | null; rate: string; disc_type: string | null; disc_value: string }>(sql`
    select d.doc_date, d.doc_no, d.id as doc_id, dl.quantity, coalesce(lu.short_name, pu.short_name) as unit, dl.unit_price_before_discount as rate,
           dl.line_discount_type as disc_type, dl.line_discount_value as disc_value
      from document_lines dl
      join documents d on d.id = dl.document_id
      join contacts c on c.id = d.contact_id
      join products p on p.id = dl.product_id
      left join units lu on lu.id = dl.unit_id left join units pu on pu.id = p.unit_id
     where d.business_id = ${bid} and d.contact_id = ${contactId} and dl.variation_id = ${variationId} and not c.is_default
       and d.type = ${kind} and ${kind === "sale" ? sql`d.status = 'final'` : sql`d.status <> 'cancelled'`}
     order by d.doc_date desc, d.id desc
     limit ${Math.min(Math.max(limit, 1), 20)}`);
  return rows.map((r) => {
    const v = new Decimal(r.disc_value ?? 0);
    return {
      date: new Date(r.doc_date).toISOString(), docNo: r.doc_no, docId: Number(r.doc_id), qty: new Decimal(r.quantity).toString(), unit: r.unit,
      rate: new Decimal(r.rate).toFixed(2), discount: r.disc_type && v.gt(0) ? (r.disc_type === "percentage" ? `${v.toString()}%` : v.toFixed(2)) : null
    };
  });
}
