import { sql } from "drizzle-orm";

/**
 * How a document line is reported on the VAT return (review M13). Worked out once, when the line posts, and stored in
 * document_lines.tax_class, so renaming a tax category or changing the customer's registration type later does not move
 * a filed line to another box. Aliases: `dl` the line, `tc` its tax category, `c` the document's contact.
 *   std          carries tax
 *   rc_goods /   no tax on the line, category named "…reverse charge…" (goods when the name says so) — VAT 201 boxes 3 / 6
 *   rc_services
 *   zero         no tax, buyer abroad (export) or any other untaxed category
 *   exempt       no tax, category named "Exempt…"
 */
export const TAX_CLASS_EXPR = sql`(case
  when abs(dl.unit_tax) > 0.00001 then 'std'
  when tc.name ~* 'reverse charge' then case when tc.name ~* 'goods' then 'rc_goods' else 'rc_services' end
  when coalesce(c.gst_type, '') = 'export' then 'zero'
  when tc.name ~* 'exempt' then 'exempt'
  else 'zero' end)`;

/** The class as the return reads it: the frozen one, or (lines posted before it was stored) worked out now. */
export const LINE_TAX_CLASS = sql`coalesce(dl.tax_class, ${TAX_CLASS_EXPR})`;
