/**
 * TemplateSettings — what a company changes on a template (docs/33 §4.3). A built-in has defaults; a company's copy
 * (print_templates.settings) stores only what it changed, merged over them by `resolveSettings`. Some keys are
 * locked per template for its country (a Saudi tax invoice always shows the buyer's VAT no. and the QR): `LOCKS`.
 * Pure: safe in client components (the settings screen previews with it).
 */
import { z } from "zod";
import type { DocKind } from "./doc";

const text = (max: number) => z.string().trim().max(max);
const bi = z.object({ en: text(80), ar: text(80).optional() });

export const templateSettingsSchema = z.object({
  header: z.object({
    mode: z.enum(["logo", "letterhead"]),
    logoUrl: text(500).optional(),
    letterheadUrl: text(500).optional(),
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
  footer: z.object({ terms: text(2000).optional(), bank: text(500).optional(), text: text(500).optional(), signature: z.boolean(), stamp: z.boolean() }),
  qr: z.object({ kind: z.enum(["auto", "zatca", "irn", "none"]), size: z.enum(["small", "normal", "large"]) }),
  style: z.object({
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    density: z.enum(["compact", "normal", "large"]),
    language: z.enum(["en", "ar", "bilingual"]),
    /** thermal paper width */
    width: z.union([z.literal(80), z.literal(58)]),
  }),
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
  style: { accent: "#0B3D91", density: "normal", language: "en", width: 80 },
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
