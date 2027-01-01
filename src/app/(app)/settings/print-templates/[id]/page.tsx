import { notFound } from "next/navigation";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { businessCountry } from "@/lib/countries";
import { displayTimeZone } from "@/lib/format";
import { taxWords } from "@/lib/tax-system";
import { buildSalePrintDoc } from "@/lib/print/build/sale";
import { businessDarkness } from "@/lib/print/settings";
import { sampleDoc } from "@/lib/print/sample";
import { getCompanyTemplate } from "@/lib/services/print-templates";
import { TEMPLATES } from "@/components/print/templates";
import { TemplateEditor } from "@/components/print/settings/TemplateEditor";

/** Settings › Print templates › edit a company template, previewed live on the latest bill (or a sample). */
export default async function PrintTemplateEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const session = await requirePermission("settings.print_templates.edit");
  const b = session.business!;
  const t = await getCompanyTemplate(session, Number(id));
  if (!t) notFound();
  const def = TEMPLATES[t.baseKey];
  const pos = def.paper === "thermal";
  // the latest bill on this paper's usual kind (POS on thermal, invoices on A4)
  const posSql = sql`(coalesce(${s.documents.subType}, '') = 'pos' or ${s.documents.tokenNo} is not null or ${s.documents.orderType} is not null)`;
  const [latest] = await (await getDb()).select({ id: s.documents.id }).from(s.documents)
    .where(and(eq(s.documents.businessId, b.id), eq(s.documents.type, "sale"), eq(s.documents.status, "final"), or(isNull(s.documents.subType), ne(s.documents.subType, "rental")), pos ? posSql : sql`not ${posSql}`))
    .orderBy(desc(s.documents.id)).limit(1);
  let sample = latest ? await buildSalePrintDoc(session, latest.id) : null;
  if (!sample) {
    const country = businessCountry(b);
    const tz = b.timeZone || displayTimeZone();
    sample = sampleDoc(taxWords(b), {
      currency: (b.currencyCode || country.currencyCode || "INR").toUpperCase(), symbol: b.currencySymbol || country.currencySymbol,
      placement: b.currencyPlacement === "after" ? "after" : "before", timeZone: tz,
    }, { name: b.name, taxNumber: b.taxNumber1, logoUrl: b.logoUrl }, pos ? "pos_bill" : "sale_invoice");
  }
  // the client never needs the stored print choice
  const { source: _src, ...doc } = sample;
  void _src;
  // keyed by version: after Save or Restore it starts again from what was stored (cleaned HTML / CSS)
  return <TemplateEditor key={t.version} id={t.id} baseKey={t.baseKey} name={t.name} version={t.version} settings={t.settings} versions={t.versions} sample={doc} tz={sample.locale.timeZone} shopDarkness={businessDarkness(b.settings)} />;
}
