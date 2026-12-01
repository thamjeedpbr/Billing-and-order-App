/**
 * TemplateSettings — what a company changes on a template (docs/33 §4.3). A built-in has defaults; a company's copy
 * (print_templates.settings) stores only what it changed, merged over them by `resolveSettings`. Some keys are
 * locked per template for its country (a Saudi tax invoice always shows the buyer's VAT no. and the QR): `LOCKS`.
 * Pure: safe in client components (the settings screen previews with it).
 */
import { z } from "zod";
import type { DocKind } from "./doc";

const text = (max: number) => z.string().trim().max(max);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/**
 * The parts of a printed page a company can drag into another order or hide (Settings › Print templates › Layout).
 * A template draws the ones it has (templates/index.ts `sections`); keys it doesn't have are ignored.
 */
export const SECTION_KEYS = ["header", "title", "details", "party", "token", "items", "totals", "summary", "payments", "notes", "qr", "terms", "signature", "footer"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const SECTION_LABEL: Record<SectionKey, string> = {
  header: "Header (logo, letterhead or HTML)", title: "Heading", details: "Number, date and references", party: "Customer", token: "Token no.",
  items: "Items table", totals: "Words and totals", summary: "HSN / tax summary", payments: "Payments", notes: "Notes", qr: "QR code",
  terms: "Terms and bank details", signature: "Signature", footer: "Footer (text or HTML)",
};
/** The items table's columns, in the order a company may drag them. */
export const COLUMN_KEYS = ["no", "item", "sku", "hsn", "qty", "rate", "discount", "taxable", "tax", "amount"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export const COLUMN_LABEL: Record<ColumnKey, string> = { no: "#", item: "Item", sku: "SKU / code", hsn: "HSN / SAC", qty: "Qty", rate: "Rate", discount: "Discount", taxable: "Taxable value", tax: "Tax (rate and amount)", amount: "Amount" };
const layoutKey = z.string().trim().max(30);
const bi = z.object({ en: text(80), ar: text(80).optional() });

export const templateSettingsSchema = z.object({
  header: z.object({
    mode: z.enum(["logo", "letterhead", "html"]),
    logoUrl: text(500).optional(),
    letterheadUrl: text(500).optional(),
    /** the company's own header, cleaned (lib/print/html.ts); `{{name}}`, `{{logo}}`… are filled in */
    html: text(60_000).optional(),
    nameEn: text(120).optional(),
    nameAr: text(120).optional(),
    lines: z.array(text(160)).max(5),
    useBranchAddress: z.boolean(),
    showTaxNo: z.boolean(),
    showCrNo: z.boolean(),
  }),
  headings: z.record(z.string(), bi).default({}),
  labels: z.record(z.string(), text(60)).default({}),
  dateFormat: z.enum(["dd MMM yyyy", "dd/mm/yyyy", "yyyy-mm-dd"]),
  party: z.object({ showAddress: z.boolean(), showTaxNo: z.boolean(), showPhone: z.boolean(), nationalAddress: z.boolean() }),
  columns: z.object({ sku: z.boolean(), hsn: z.boolean(), discount: z.boolean(), serial: z.boolean(), unitPriceIncl: z.boolean(), taxPerLine: z.boolean() }),
  totals: z.object({ words: z.enum(["off", "en", "ar", "both"]), taxSummary: z.boolean(), showPaidAndDue: z.boolean() }),
  footer: z.object({ terms: text(2000).optional(), bank: text(500).optional(), text: text(500).optional(), signature: z.boolean(), stamp: z.boolean(),
    /** the company's own footer HTML: printed in place of the footer text */
    html: text(60_000).optional() }),
  qr: z.object({ kind: z.enum(["auto", "zatca", "irn", "none"]), size: z.enum(["small", "normal", "large"]) }),
  style: z.object({
    accent: hex,
    /** text, muted text, lines and the table heading's background (A4) */
    ink: hex, muted: hex, line: hex, headBg: hex,
    font: z.enum(["sans", "serif", "mono", "condensed"]),
    /** A4 page margin, mm */
    margin: z.number().int().min(4).max(30),
    density: z.enum(["compact", "normal", "large"]),
    language: z.enum(["en", "ar", "bilingual"]),
    /** thermal paper width */
    width: z.union([z.literal(80), z.literal(58)]),
    /** the company's own CSS, cleaned and scoped to the page (lib/print/html.ts scopedCss) */
    css: text(20_000).optional(),
  }),
  /** drag and drop: the page's sections and the items table's columns in the company's order, and what is hidden */
  // plain names, not an enum: a key a later version drops is skipped (orderSections), not a reason to lose the rest
  layout: z.object({ order: z.array(layoutKey).max(30), hidden: z.array(layoutKey).max(30), columns: z.array(layoutKey).max(20), hiddenColumns: z.array(layoutKey).max(20) }),
});
export type TemplateSettings = z.infer<typeof templateSettingsSchema>;

/** What a company saves: any part of the settings; missing keys keep the built-in's. */
export const templateOverridesSchema = z.object({
  header: templateSettingsSchema.shape.header.partial(),
  headings: z.record(z.string(), bi),
  labels: z.record(z.string(), text(60)),
  dateFormat: templateSettingsSchema.shape.dateFormat,
  party: templateSettingsSchema.shape.party.partial(),
  columns: templateSettingsSchema.shape.columns.partial(),
  totals: templateSettingsSchema.shape.totals.partial(),
  footer: templateSettingsSchema.shape.footer.partial(),
  qr: templateSettingsSchema.shape.qr.partial(),
  style: templateSettingsSchema.shape.style.partial(),
  layout: templateSettingsSchema.shape.layout.partial(),
}).partial();
export type TemplateOverrides = z.infer<typeof templateOverridesSchema>;

export const BASE_SETTINGS: TemplateSettings = {
  header: { mode: "logo", lines: [], useBranchAddress: true, showTaxNo: true, showCrNo: true },
  headings: {},
  labels: {},
  dateFormat: "dd MMM yyyy",
  party: { showAddress: true, showTaxNo: true, showPhone: true, nationalAddress: false },
  columns: { sku: false, hsn: true, discount: true, serial: true, unitPriceIncl: false, taxPerLine: true },
  totals: { words: "both", taxSummary: true, showPaidAndDue: true },
  footer: { signature: true, stamp: false },
  qr: { kind: "auto", size: "normal" },
  style: { accent: "#0B3D91", ink: "#111827", muted: "#6b7280", line: "#9ca3af", headBg: "#f3f4f6", font: "sans", margin: 12, density: "normal", language: "en", width: 80 },
  layout: { order: [], hidden: [], columns: [], hiddenColumns: [] },
};

/** A template's defaults over the base (templates/index.ts declares them). */
export type TemplateDefaults = TemplateOverrides;

/** Locked keys, "section.key", per built-in: shown on and greyed on the settings screen, ignored when saved. */
export type Lock = { key: string; value: unknown; reason: string };

/** Merge: base ← the template's defaults ← the company's overrides; then the template's locks win. */
export function resolveSettings(defaults: TemplateDefaults | undefined, overrides: TemplateOverrides | null | undefined, locks: readonly Lock[] = []): TemplateSettings {
  const parsed = templateOverridesSchema.safeParse(overrides ?? {});
  const o = parsed.success ? parsed.data : {};
  const d = defaults ?? {};
  const out: TemplateSettings = {
    header: { ...BASE_SETTINGS.header, ...d.header, ...o.header, lines: o.header?.lines ?? d.header?.lines ?? BASE_SETTINGS.header.lines },
    headings: { ...BASE_SETTINGS.headings, ...d.headings, ...o.headings },
    labels: { ...BASE_SETTINGS.labels, ...d.labels, ...o.labels },
    dateFormat: o.dateFormat ?? d.dateFormat ?? BASE_SETTINGS.dateFormat,
    party: { ...BASE_SETTINGS.party, ...d.party, ...o.party },
    columns: { ...BASE_SETTINGS.columns, ...d.columns, ...o.columns },
    totals: { ...BASE_SETTINGS.totals, ...d.totals, ...o.totals },
    footer: { ...BASE_SETTINGS.footer, ...d.footer, ...o.footer },
    qr: { ...BASE_SETTINGS.qr, ...d.qr, ...o.qr },
    style: { ...BASE_SETTINGS.style, ...d.style, ...o.style },
    layout: { ...BASE_SETTINGS.layout, ...d.layout, ...o.layout },
  };
  for (const l of locks) {
    const [sec, key] = l.key.split(".") as [keyof TemplateSettings, string];
    const section = out[sec] as Record<string, unknown> | undefined;
    if (section && typeof section === "object") section[key] = l.value;
  }
  return out;
}

/** The heading a document prints: the company's for this kind, else the template's choice. */
export function headingFor(s: TemplateSettings, kind: DocKind, fallback: { en: string; ar?: string | null }): { en: string; ar: string | null } {
  const h = s.headings[kind];
  return h?.en ? { en: h.en, ar: h.ar || null } : { en: fallback.en, ar: fallback.ar ?? null };
}

/** A printed label: the company's wording, else ours. */
export const label = (s: TemplateSettings, key: string, fallback: string) => s.labels[key] || fallback;

/**
 * The template's sections in the company's order: the ones it named first (as dragged), then any it didn't name in
 * the template's own order (a section added to a template later still prints). Hidden ones are left out unless
 * the template needs them (`required`: a Saudi tax invoice keeps its QR).
 */
export function orderSections<K extends string>(own: readonly K[], s: TemplateSettings, required: readonly K[] = []): K[] {
  const set = new Set<string>(own);
  const picked = s.layout.order.filter((k) => set.has(k)) as K[];
  const all = [...new Set([...picked, ...own])];
  return all.filter((k) => required.includes(k) || !s.layout.hidden.includes(k));
}

/** The items table's columns in the company's order (same rule as sections); which print is the table's choice. */
export function orderColumns<K extends ColumnKey>(own: readonly K[], s: TemplateSettings): K[] {
  const set = new Set<string>(own);
  const picked = s.layout.columns.filter((k) => set.has(k)) as K[];
  return [...new Set([...picked, ...own])].filter((k) => k === "item" || k === "qty" || k === "amount" || !s.layout.hiddenColumns.includes(k));
}
