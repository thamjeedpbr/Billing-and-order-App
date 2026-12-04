import { sql } from "drizzle-orm";
import type { Tx } from "./stock";

/**
 * Per-document arithmetic check (review M8). The books read a bill's header figures (grand_total, tax_amount,
 * tax_breakup, charges); nothing else proves they add up. Report only, like stockDrift: a row here is evidence of a
 * write outside computeTotals (an import, a hand edit, a merge gone wrong) and a person should look at it.
 *
 *   header: grand_total = subtotal − discount_amount + shipping_charges + Σ other_charges + round_off
 *   tax:    Σ tax_breakup.amount = tax_amount        (only when the bill carries a breakup)
 *   lines:  Σ line_total = subtotal                  (sales, purchases and their returns, when they have lines)
 *
 * delivery_charge / packing_charge are not in the sum: no posting path adds them to grand_total (shop-front delivery is
 * billed as shipping_charges); they are only carried along on a merge.
 */
export type DocTotalsDrift = { id: number; type: string; doc_no: string | null; check: "header" | "tax" | "lines"; stored: string; expected: string };

export async function documentTotalsDrift(db: Tx, businessId: number, opts: { ids?: number[]; tolerance?: number } = {}) {
  const tol = opts.tolerance ?? 0.01;
  const only = opts.ids?.length ? sql`and d.id in (${sql.join(opts.ids.map((i) => sql`${i}::bigint`), sql`, `)})` : sql``;
  return db.execute<DocTotalsDrift>(sql`
    with d as (
      select d.id, d.type, d.doc_no, d.subtotal, d.discount_amount, d.shipping_charges, d.round_off, d.grand_total, d.tax_amount, d.tax_breakup,
        coalesce((select sum((c->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(d.other_charges) = 'array' then d.other_charges else '[]'::jsonb end) c), 0) as other,
        (select sum((c->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(d.tax_breakup) = 'array' then d.tax_breakup else '[]'::jsonb end) c) as breakup,
        (select sum(l.line_total) from document_lines l where l.document_id = d.id) as lines
      from documents d
      where d.business_id = ${businessId}
        and d.type in ('sale', 'sale_return', 'purchase', 'purchase_return', 'expense')
        and d.status not in ('draft', 'cancelled', 'quotation', 'ordered')
        ${only}
    )
    select id, type, doc_no, 'header' as "check", grand_total::text as stored, (subtotal - discount_amount + shipping_charges + other + round_off)::text as expected
      from d where abs(grand_total - (subtotal - discount_amount + shipping_charges + other + round_off)) > ${tol}
    union all
    select id, type, doc_no, 'tax', tax_amount::text, breakup::text
      from d where breakup is not null and abs(tax_amount - breakup) > ${tol}
    union all
    select id, type, doc_no, 'lines', subtotal::text, lines::text
      from d where type <> 'expense' and lines is not null and abs(subtotal - lines) > ${tol}
    order by id`);
}
