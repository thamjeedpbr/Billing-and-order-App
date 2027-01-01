import "server-only";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import type { DocKind, Paper } from "@/lib/print/doc";
import { sanitizeCss, sanitizeHtml } from "@/lib/print/html";
import { businessDarkness, resolveSettings, templateOverridesSchema, type Darkness, type Lock, type TemplateOverrides, type TemplateSettings } from "@/lib/print/settings";
import { COMMERCIAL_KINDS, TEMPLATES, countryPack, isTemplateKey, templateDef, usable, type TemplateKey } from "@/components/print/templates";
import { taxWords } from "@/lib/tax-system";
import { logEvent } from "@/lib/db/log";

/**
 * Print templates (docs/33 §4): which template prints a document, the company's own copies with their versions, and
 * Settings › Print templates. Not a "use server" file: app/(app)/settings/print-templates/actions.ts wraps the writes.
 *
 * Resolution: the branch's assignment → the business's → the country pack → the standard template.
 * Freeze: when a sale is finalised, the company templates it would print with are written to `documents.meta.print`
 * (same transaction), and a reprint uses those versions.
 */

/** The kinds Settings › Print templates lists (what has a print today or in this phase). */
export const ASSIGNABLE_KINDS: Array<{ kind: DocKind; label: string; papers: Paper[] }> = [
  { kind: "sale_invoice", label: "Sales invoice", papers: ["a4", "thermal"] },
  { kind: "pos_bill", label: "POS bill", papers: ["thermal", "a4"] },
  { kind: "credit_note", label: "Credit note (sale return)", papers: ["a4", "thermal"] },
  { kind: "debit_note", label: "Debit note", papers: ["a4"] },
  { kind: "advance_invoice", label: "Advance invoice (ZATCA)", papers: ["a4", "thermal"] },
  { kind: "quotation", label: "Quotation", papers: ["a4"] },
  { kind: "sales_order", label: "Sales order", papers: ["a4", "thermal"] },
  { kind: "delivery_note", label: "Delivery note", papers: ["a4"] },
  { kind: "purchase_order", label: "Purchase order", papers: ["a4"] },
  { kind: "goods_received", label: "Goods received note", papers: ["a4"] },
  { kind: "purchase_return", label: "Purchase return", papers: ["a4"] },
];

export type Resolved = {
  key: TemplateKey;
  settings: TemplateSettings;
  templateId: number | null;
  version: number | null;
  copies: number;
  /** where the choice came from, for the settings screen */
  source: "branch" | "business" | "country" | "preview";
};
export type FrozenPrint = Record<string, { templateId: number; version: number }>;
const frozenKey = (kind: DocKind, paper: Paper) => `${kind}:${paper}`;

type Db = Tx | Awaited<ReturnType<typeof getDb>>;

/** Settings of a company template at a version (the live one when none or the version was not kept). */
async function templateAt(db: Db, businessId: number, templateId: number, version?: number | null) {
  const [t] = await db.select().from(s.printTemplates).where(and(eq(s.printTemplates.id, templateId), eq(s.printTemplates.businessId, businessId)));
  if (!t || !isTemplateKey(t.baseKey)) return null;
  if (version && version !== t.version) {
    const [v] = await db.select({ settings: s.printTemplateVersions.settings }).from(s.printTemplateVersions).where(and(eq(s.printTemplateVersions.templateId, templateId), eq(s.printTemplateVersions.version, version)));
    if (v) return { key: t.baseKey as TemplateKey, overrides: v.settings, version, deleted: !!t.deletedAt };
  }
  return { key: t.baseKey as TemplateKey, overrides: t.settings, version: t.version, deleted: !!t.deletedAt };
}

const settingsWith = (darkness: Darkness) => (key: TemplateKey, overrides: TemplateOverrides | null, heading?: { en: string; ar?: string } | null, kind?: DocKind) => {
  const def = templateDef(key);
  const o: TemplateOverrides = { ...(overrides ?? {}) };
  if (heading?.en && kind) o.headings = { ...(o.headings ?? {}), [kind]: heading };
  return resolveSettings(def.defaults, o, def.locks, darkness);
};

/** The template a document prints with. `frozen`: documents.meta.print; `preview`: ?template= / ?tid= from the settings screen. */
export async function resolvePrint(db: Db, b: { id: number; countryId?: number | null; taxLabel1?: string | null; settings?: unknown }, opts: { locationId: number | null; kind: DocKind; paper: Paper; frozen?: unknown; preview?: { key?: string | null; templateId?: number | null } }): Promise<Resolved> {
  const { kind, paper } = opts;
  // not frozen with the bill: it is about the printer, so an old bill reprints as dark as a new one
  const settingsOf = settingsWith(businessDarkness(b.settings));
  if (opts.preview?.templateId) {
    const t = await templateAt(db, b.id, opts.preview.templateId);
    if (t) { const key = usable(t.key, kind, paper); return { key, settings: settingsOf(key, key === t.key ? t.overrides : null), templateId: opts.preview.templateId, version: t.version, copies: 1, source: "preview" }; }
  }
  if (opts.preview?.key && isTemplateKey(opts.preview.key)) {
    const key = usable(opts.preview.key, kind, paper);
    return { key, settings: settingsOf(key, null), templateId: null, version: null, copies: 1, source: "preview" };
  }
  const rows = await db.select().from(s.printAssignments).where(and(eq(s.printAssignments.businessId, b.id), eq(s.printAssignments.docKind, kind), eq(s.printAssignments.paper, paper),
    opts.locationId ? or(eq(s.printAssignments.locationId, opts.locationId), isNull(s.printAssignments.locationId)) : isNull(s.printAssignments.locationId)));
  const row = rows.find((r) => r.locationId != null) ?? rows.find((r) => r.locationId == null) ?? null;
  const frozen = (opts.frozen as FrozenPrint | null | undefined)?.[frozenKey(kind, paper)];
  if (row) {
    const tid = frozen?.templateId ?? row.templateId;
    if (tid) {
      const t = await templateAt(db, b.id, tid, frozen?.templateId === tid ? frozen.version : null);
      if (t) {
        const key = usable(t.key, kind, paper);
        return { key, settings: settingsOf(key, key === t.key ? t.overrides : null, row.heading, kind), templateId: tid, version: t.version, copies: row.copies, source: row.locationId ? "branch" : "business" };
      }
    }
    if (row.templateKey && isTemplateKey(row.templateKey)) {
      const key = usable(row.templateKey, kind, paper);
      return { key, settings: settingsOf(key, null, row.heading, kind), templateId: null, version: null, copies: row.copies, source: row.locationId ? "branch" : "business" };
    }
  }
  if (frozen) {
    const t = await templateAt(db, b.id, frozen.templateId, frozen.version);
    if (t) { const key = usable(t.key, kind, paper); return { key, settings: settingsOf(key, key === t.key ? t.overrides : null), templateId: frozen.templateId, version: t.version, copies: 1, source: "business" }; }
  }
  const key = usable(countryPack(taxWords(b).country, kind, paper), kind, paper);
  return { key, settings: settingsOf(key, null), templateId: null, version: null, copies: 1, source: "country" };
}

/** At finalise (same transaction): the company templates a sale would print with, so reprints keep that version. */
export async function freezePrintChoice(tx: Tx, businessId: number, documentId: number, locationId: number | null) {
  const rows = await tx.select({ kind: s.printAssignments.docKind, paper: s.printAssignments.paper, loc: s.printAssignments.locationId, templateId: s.printAssignments.templateId, version: s.printTemplates.version })
    .from(s.printAssignments).innerJoin(s.printTemplates, eq(s.printTemplates.id, s.printAssignments.templateId))
    .where(and(eq(s.printAssignments.businessId, businessId), inArray(s.printAssignments.docKind, ["sale_invoice", "pos_bill"]),
      locationId ? or(eq(s.printAssignments.locationId, locationId), isNull(s.printAssignments.locationId)) : isNull(s.printAssignments.locationId)));
  if (!rows.length) return;
  const out: FrozenPrint = {};
  // a branch's own choice wins over the business's
  for (const r of [...rows].sort((a, b) => (a.loc == null ? 0 : 1) - (b.loc == null ? 0 : 1))) out[`${r.kind}:${r.paper}`] = { templateId: r.templateId!, version: r.version };
  await tx.update(s.documents).set({ meta: sql`${s.documents.meta} || ${JSON.stringify({ print: out })}::jsonb` }).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
}

// ---------------------------------------------------------------- settings screen: reads

export type CompanyTemplate = { id: number; baseKey: TemplateKey; name: string; version: number; settings: TemplateOverrides; updatedAt: string | null };
export type Assignment = { id: number; locationId: number | null; docKind: DocKind; paper: Paper; templateKey: TemplateKey | null; templateId: number | null; copies: number; heading: { en: string; ar?: string } | null };

export async function listCompanyTemplates(session: Session): Promise<CompanyTemplate[]> {
  const db = await getDb();
  const rows = await db.select().from(s.printTemplates).where(and(eq(s.printTemplates.businessId, session.business!.id), isNull(s.printTemplates.deletedAt))).orderBy(s.printTemplates.name);
  return rows.filter((r) => isTemplateKey(r.baseKey)).map((r) => ({ id: r.id, baseKey: r.baseKey as TemplateKey, name: r.name, version: r.version, settings: r.settings ?? {}, updatedAt: r.updatedAt ? r.updatedAt.toISOString() : null }));
}

export async function getCompanyTemplate(session: Session, id: number) {
  const db = await getDb();
  const [r] = await db.select().from(s.printTemplates).where(and(eq(s.printTemplates.id, id), eq(s.printTemplates.businessId, session.business!.id), isNull(s.printTemplates.deletedAt)));
  if (!r || !isTemplateKey(r.baseKey)) return null;
  const versions = await db.select({ version: s.printTemplateVersions.version, savedAt: s.printTemplateVersions.savedAt, by: s.users.firstName })
    .from(s.printTemplateVersions).leftJoin(s.users, eq(s.users.id, s.printTemplateVersions.savedBy))
    .where(eq(s.printTemplateVersions.templateId, id)).orderBy(desc(s.printTemplateVersions.version)).limit(30);
  return { id: r.id, baseKey: r.baseKey as TemplateKey, name: r.name, version: r.version, settings: r.settings ?? {}, versions: versions.map((v) => ({ version: v.version, savedAt: v.savedAt.toISOString(), by: v.by ?? "" })) };
}

export async function listAssignments(session: Session): Promise<Assignment[]> {
  const db = await getDb();
  const rows = await db.select().from(s.printAssignments).where(eq(s.printAssignments.businessId, session.business!.id));
  return rows.map((r) => ({ id: r.id, locationId: r.locationId, docKind: r.docKind as DocKind, paper: r.paper === "thermal" ? "thermal" : "a4", templateKey: isTemplateKey(r.templateKey) ? r.templateKey : null, templateId: r.templateId, copies: r.copies, heading: r.heading ?? null }));
}

// ---------------------------------------------------------------- settings screen: writes

const kindSchema = z.string().refine((k): k is DocKind => (COMMERCIAL_KINDS as string[]).includes(k), "Unknown document");
export const assignmentSchema = z.object({
  locationId: z.coerce.number().int().positive().nullable().default(null),
  docKind: kindSchema,
  paper: z.enum(["a4", "thermal"]),
  /** "a4.saudi" (built-in) or "t:12" (the company's template 12); "" = back to the country default */
  choice: z.string().trim().max(40),
  copies: z.coerce.number().int().min(1).max(3).default(1),
  headingEn: z.string().trim().max(80).default(""),
  headingAr: z.string().trim().max(80).default(""),
});

export async function saveAssignment(tx: Tx, session: Session, input: z.infer<typeof assignmentSchema>) {
  const bid = session.business!.id;
  if (input.locationId) {
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid)));
    if (!l) throw new AppError("Unknown branch", "locationId");
  }
  const where = and(eq(s.printAssignments.businessId, bid), eq(s.printAssignments.docKind, input.docKind), eq(s.printAssignments.paper, input.paper),
    input.locationId ? eq(s.printAssignments.locationId, input.locationId) : isNull(s.printAssignments.locationId));
  if (!input.choice) { await tx.delete(s.printAssignments).where(where); return { cleared: true }; }
  let templateKey: string | null = null, templateId: number | null = null, base: TemplateKey;
  if (input.choice.startsWith("t:")) {
    templateId = Number(input.choice.slice(2));
    const [t] = await tx.select({ baseKey: s.printTemplates.baseKey }).from(s.printTemplates).where(and(eq(s.printTemplates.id, templateId), eq(s.printTemplates.businessId, bid), isNull(s.printTemplates.deletedAt)));
    if (!t || !isTemplateKey(t.baseKey)) throw new AppError("That template is gone", "choice");
    base = t.baseKey;
  } else {
    if (!isTemplateKey(input.choice)) throw new AppError("Unknown template", "choice");
    templateKey = input.choice; base = input.choice;
  }
  const def = templateDef(base);
  if (def.paper !== input.paper) throw new AppError(`${def.name} is for ${def.paper === "a4" ? "A4" : "thermal"} paper`, "choice");
  if (!def.kinds.includes(input.docKind)) throw new AppError(`${def.name} doesn't print this document`, "choice");
  const heading = input.headingEn ? { en: input.headingEn, ...(input.headingAr ? { ar: input.headingAr } : {}) } : null;
  const values = { templateKey, templateId, copies: input.copies, heading, updatedAt: new Date() };
  const [cur] = await tx.select({ id: s.printAssignments.id }).from(s.printAssignments).where(where);
  if (cur) await tx.update(s.printAssignments).set(values).where(eq(s.printAssignments.id, cur.id));
  else await tx.insert(s.printAssignments).values({ businessId: bid, locationId: input.locationId, docKind: input.docKind, paper: input.paper, ...values });
  return { cleared: false };
}

/** Settings › Printers › Print darkness: every 80 / 58 mm receipt of the business, unless its template has its own. */
export async function saveReceiptDarkness(tx: Tx, session: Session, darkness: Darkness) {
  const bid = session.business!.id;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{print}', coalesce(settings->'print', '{}'::jsonb) || ${JSON.stringify({ darkness })}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "print_settings", entityId: bid, action: "darkness", changes: { darkness } });
}

/** Fill the business's rows from its country pack (docs/33 §4.4); rows the company set stay. */
export async function applyCountryPack(tx: Tx, session: Session) {
  const b = session.business!;
  const country = taxWords(b).country;
  const have = await tx.select({ kind: s.printAssignments.docKind, paper: s.printAssignments.paper }).from(s.printAssignments).where(and(eq(s.printAssignments.businessId, b.id), isNull(s.printAssignments.locationId)));
  const set = new Set(have.map((r) => `${r.kind}:${r.paper}`));
  const rows = ASSIGNABLE_KINDS.flatMap((k) => k.papers.map((paper) => ({ kind: k.kind, paper }))).filter((r) => !set.has(`${r.kind}:${r.paper}`))
    .map((r) => ({ businessId: b.id, locationId: null, docKind: r.kind, paper: r.paper, templateKey: countryPack(country, r.kind, r.paper), copies: 1 }));
  if (rows.length) await tx.insert(s.printAssignments).values(rows);
  return { added: rows.length };
}

/** Locked keys can't be saved: the built-in's value always wins (settings.ts resolveSettings); drop them from what's stored. */
function withoutLocks(o: TemplateOverrides, locks: readonly Lock[]): TemplateOverrides {
  const out = structuredClone(o) as Record<string, Record<string, unknown> | undefined>;
  for (const l of locks) { const [sec, key] = l.key.split(".") as [string, string]; if (out[sec] && typeof out[sec] === "object") delete out[sec]![key]; }
  return out as TemplateOverrides;
}

/** The company's own HTML and CSS, cleaned before it is stored (it is cleaned again when it prints). */
function cleanCustom(o: TemplateOverrides): TemplateOverrides {
  const out = structuredClone(o);
  if (out.header?.html !== undefined) out.header.html = sanitizeHtml(out.header.html);
  if (out.footer?.html !== undefined) out.footer.html = sanitizeHtml(out.footer.html);
  if (out.style?.css !== undefined) out.style.css = sanitizeCss(out.style.css);
  return out;
}

export const newTemplateSchema = z.object({ baseKey: z.string().refine(isTemplateKey, "Pick a template"), name: z.string().trim().min(1, "Name it").max(80), fromId: z.coerce.number().int().positive().optional() });

export async function createCompanyTemplate(tx: Tx, session: Session, input: z.infer<typeof newTemplateSchema>) {
  const bid = session.business!.id;
  let settings: TemplateOverrides = {};
  if (input.fromId) {
    const [src] = await tx.select({ settings: s.printTemplates.settings, baseKey: s.printTemplates.baseKey }).from(s.printTemplates).where(and(eq(s.printTemplates.id, input.fromId), eq(s.printTemplates.businessId, bid)));
    if (src && src.baseKey === input.baseKey) settings = src.settings ?? {};
  }
  const [dup] = await tx.select({ id: s.printTemplates.id }).from(s.printTemplates).where(and(eq(s.printTemplates.businessId, bid), sql`lower(${s.printTemplates.name}) = lower(${input.name})`, isNull(s.printTemplates.deletedAt)));
  if (dup) throw new AppError("A template with this name exists", "name");
  const [t] = await tx.insert(s.printTemplates).values({ businessId: bid, baseKey: input.baseKey, name: input.name, settings, version: 1, createdBy: session.user.id }).returning({ id: s.printTemplates.id });
  await tx.insert(s.printTemplateVersions).values({ businessId: bid, templateId: t!.id, version: 1, settings, savedBy: session.user.id });
  return { id: t!.id };
}

export const saveTemplateSchema = z.object({ id: z.coerce.number().int().positive(), name: z.string().trim().min(1, "Name it").max(80), settings: templateOverridesSchema, version: z.coerce.number().int().positive() });

/** Save = a new version (the old one is kept; bills issued under it keep printing with it). */
export async function saveCompanyTemplate(tx: Tx, session: Session, input: z.infer<typeof saveTemplateSchema>) {
  const bid = session.business!.id;
  const [t] = await tx.select().from(s.printTemplates).where(and(eq(s.printTemplates.id, input.id), eq(s.printTemplates.businessId, bid), isNull(s.printTemplates.deletedAt))).for("update");
  if (!t || !isTemplateKey(t.baseKey)) throw new AppError("Template not found");
  if (t.version !== input.version) throw new AppError("Someone saved this template meanwhile — reload to see their changes");
  const settings = cleanCustom(withoutLocks(input.settings, TEMPLATES[t.baseKey as TemplateKey].locks));
  const version = t.version + 1;
  await tx.update(s.printTemplates).set({ name: input.name, settings, version, updatedAt: new Date() }).where(eq(s.printTemplates.id, t.id));
  await tx.insert(s.printTemplateVersions).values({ businessId: bid, templateId: t.id, version, settings, savedBy: session.user.id });
  return { version };
}

/** Restore an old version as a new one; reset = restore the built-in (no overrides). */
export async function restoreTemplateVersion(tx: Tx, session: Session, id: number, version: number | "builtin") {
  const bid = session.business!.id;
  const [t] = await tx.select().from(s.printTemplates).where(and(eq(s.printTemplates.id, id), eq(s.printTemplates.businessId, bid), isNull(s.printTemplates.deletedAt))).for("update");
  if (!t) throw new AppError("Template not found");
  let settings: TemplateOverrides = {};
  if (version !== "builtin") {
    const [v] = await tx.select({ settings: s.printTemplateVersions.settings }).from(s.printTemplateVersions).where(and(eq(s.printTemplateVersions.templateId, id), eq(s.printTemplateVersions.version, version)));
    if (!v) throw new AppError("That version is not kept");
    settings = v.settings;
  }
  const next = t.version + 1;
  await tx.update(s.printTemplates).set({ settings, version: next, updatedAt: new Date() }).where(eq(s.printTemplates.id, id));
  await tx.insert(s.printTemplateVersions).values({ businessId: bid, templateId: id, version: next, settings, savedBy: session.user.id });
  return { version: next };
}

/** Delete (soft): its versions stay, so bills issued with it still print the same; documents using it go back to the default. */
export async function deleteCompanyTemplate(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  await tx.delete(s.printAssignments).where(and(eq(s.printAssignments.businessId, bid), eq(s.printAssignments.templateId, id)));
  await tx.update(s.printTemplates).set({ deletedAt: new Date() }).where(and(eq(s.printTemplates.id, id), eq(s.printTemplates.businessId, bid)));
}
