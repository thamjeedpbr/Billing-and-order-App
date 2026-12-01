import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { can, requirePermission } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { taxWords } from "@/lib/tax-system";
import { ASSIGNABLE_KINDS, listAssignments, listCompanyTemplates } from "@/lib/services/print-templates";
import { TEMPLATES, TEMPLATE_KEYS, countryPack } from "@/components/print/templates";
import { LinkButton, LinkTabs, PageHeader } from "@/components/ui";
import { AssignTable } from "@/components/print/settings/AssignTable";
import { TemplateLibrary } from "@/components/print/settings/TemplateLibrary";

/**
 * Settings › Print templates (docs/33 §6): Documents — which template prints each document, for the business or one
 * branch; Library — the built-ins and the company's own copies (Customise opens the editor).
 */
export default async function PrintTemplatesPage({ searchParams }: { searchParams: Promise<{ tab?: string; loc?: string }> }) {
  const sp = await searchParams;
  const session = await requirePermission("settings.print_templates");
  const b = session.business!;
  const tab = sp.tab === "library" ? "library" : "documents";
  const db = await getDb();
  const [assignments, mine, locations, recent] = await Promise.all([
    listAssignments(session),
    listCompanyTemplates(session),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, b.id), isNull(s.locations.deletedAt), eq(s.locations.isActive, true))).orderBy(s.locations.name),
    // a recent bill of each kind, to preview on (POS bill / table-view invoice)
    db.select({ id: s.documents.id, pos: sql<boolean>`(${s.documents.subType} = 'pos' or ${s.documents.tokenNo} is not null or ${s.documents.orderType} is not null)` })
      .from(s.documents).where(and(eq(s.documents.businessId, b.id), eq(s.documents.type, "sale"), eq(s.documents.status, "final"), or(isNull(s.documents.subType), ne(s.documents.subType, "rental")))).orderBy(desc(s.documents.id)).limit(40),
  ]);
  const country = taxWords(b).country;
  const builtins = TEMPLATE_KEYS.map((k) => ({ key: k, name: TEMPLATES[k].name, description: TEMPLATES[k].description, paper: TEMPLATES[k].paper, country: "country" in TEMPLATES[k] ? (TEMPLATES[k] as { country?: string }).country ?? null : null, kinds: [...TEMPLATES[k].kinds] }));
  const defaults = Object.fromEntries(ASSIGNABLE_KINDS.flatMap((k) => k.papers.map((p) => [`${k.kind}:${p}`, countryPack(country, k.kind, p)])));
  const previewIds = { pos: recent.find((r) => r.pos)?.id ?? null, invoice: recent.find((r) => !r.pos)?.id ?? recent[0]?.id ?? null };
  const loc = sp.loc && /^\d+$/.test(sp.loc) ? Number(sp.loc) : null;
  return (
    <div>
      <PageHeader title="Print templates" subtitle="How invoices, bills and other documents print — the layout, header, headings, footer and QR"
        actions={<LinkButton href="/settings" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>}
        tabs={<LinkTabs label="Print templates" value={tab} href={(v) => `/settings/print-templates?tab=${v}`} tabs={[{ value: "documents", label: "Documents" }, { value: "library", label: "Library", count: mine.length }]} />} />
      {tab === "documents"
        ? <AssignTable kinds={ASSIGNABLE_KINDS} assignments={assignments} builtins={builtins} mine={mine.map((t) => ({ id: t.id, name: t.name, baseKey: t.baseKey }))} defaults={defaults} locations={locations} locationId={loc} previewIds={previewIds} />
        : <TemplateLibrary builtins={builtins} mine={mine.map((t) => ({ id: t.id, name: t.name, baseKey: t.baseKey, version: t.version, updatedAt: t.updatedAt }))} canEdit={can(session, "settings.print_templates.edit")} previewIds={previewIds} country={country} />}
    </div>
  );
}
