/**
 * TemplateSettings — what a company changes on a template (docs/33 §4.3). A built-in has defaults; a company's copy
 * (print_templates.settings) stores only what it changed, merged over them by `resolveSettings`. Some keys are
 * locked per template for its country (a Saudi tax invoice always shows the buyer's VAT no. and the QR): `LOCKS`.
 * Pure: safe in client components (the settings screen previews with it).
 */
import { z } from "zod";
import type { DocKind } from "./doc";

/** Print darkness of 80 / 58 mm receipts: the shop's choice (Settings › Printers, `settings.print.darkness`), or a template's own. */
export const DARKNESS = ["normal", "dark", "extra"] as const;
export type Darkness = (typeof DARKNESS)[number];
export const DARKNESS_LABEL: Record<Darkness, string> = { normal: "Normal", dark: "Dark", extra: "Extra dark" };
export const businessDarkness = (settings: unknown): Darkness => {
  const v = (settings as { print?: { darkness?: unknown } } | null | undefined)?.print?.darkness;
  return DARKNESS.find((d) => d === v) ?? "dark";
};

const text = (max: number) => z.string().trim().max(max);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/**
 * The parts of a printed page a company can drag into another order or hide (Settings › Print templates › Layout).
 * A template draws the ones it has (templates/index.ts `sections`); keys it doesn't have are ignored.
 */
export const SECTION_KEYS = ["header", "title", "details", "party", "token", "items", "words", "taxes", "payments", "notes", "totals", "summary", "qr", "terms", "signature", "footer"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const SECTION_LABEL: Record<SectionKey, string> = {
  header: "Header (logo, letterhead or HTML)", title: "Heading", details: "Number, date and references", party: "Customer", token: "Token no.",
  items: "Items table", words: "Amount in words", taxes: "Tax summary", totals: "Totals box", summary: "HSN summary", payments: "Payments received", notes: "Notes", qr: "QR code",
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
  columns: z.object({ sku: z.boolean(), hsn: z.boolean(), discount: z.boolean(), serial: z.boolean(), /** thermal: the category under the item */ category: z.boolean(), unitPriceIncl: z.boolean(), taxPerLine: z.boolean() }),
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
    /** thermal paper: how thick the text prints (blocks/thermal.tsx INK). A receipt printer has no grey, thin strokes come out broken */
    darkness: z.enum(DARKNESS),
    /** the company's own CSS, cleaned and scoped to the page (lib/print/html.ts scopedCss) */
    css: text(20_000).optional(),
  }),
  /** drag and drop: the page's sections and the items table's columns in the company's order, and what is hidden */
  // plain names, not an enum: a key a later version drops is skipped (orderSections), not a reason to lose the rest
  layout: z.object({
    order: z.array(layoutKey).max(30), hidden: z.array(layoutKey).max(30), columns: z.array(layoutKey).max(20), hiddenColumns: z.array(layoutKey).max(20),
    /** a section's place across the page */
    align: z.record(layoutKey, z.enum(["left", "center", "right"])),
    /** sections that start a new column beside the one before them (one row: QR beside the totals) */
    join: z.array(layoutKey).max(30),
    /** sections that sit under the one before them, in the same column of a row (words over payments) */
    stack: z.array(layoutKey).max(30),
    /** items table column widths, % of the table; `sec:<key>` = a column of sections, % of its row */
    widths: z.record(layoutKey, z.number().min(2).max(90)),
    /** single fields taken off the page with their − (customer phone, branch, a totals row…): FIELD_LABEL */
    hiddenFields: z.array(z.string().trim().max(40)).max(80),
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
  layout: templateSettingsSchema.shape.layout.partial(),
}).partial();
export type TemplateOverrides = z.infer<typeof templateOverridesSchema>;

export const BASE_SETTINGS: TemplateSettings = {
  header: { mode: "logo", lines: [], useBranchAddress: true, showTaxNo: true, showCrNo: true },
  headings: {},
  labels: {},
  dateFormat: "dd MMM yyyy",
  party: { showAddress: true, showTaxNo: true, showPhone: true, nationalAddress: false },
  columns: { sku: false, hsn: true, discount: true, serial: true, category: true, unitPriceIncl: false, taxPerLine: true },
  totals: { words: "both", taxSummary: true, showPaidAndDue: true },
  footer: { signature: true, stamp: false },
  qr: { kind: "auto", size: "normal" },
  style: { accent: "#0B3D91", ink: "#111827", muted: "#6b7280", line: "#9ca3af", headBg: "#f3f4f6", font: "sans", margin: 12, density: "normal", language: "en", width: 80, darkness: "dark" },
  layout: { order: [], hidden: [], columns: [], hiddenColumns: [], align: {}, join: [], stack: [], widths: {}, hiddenFields: [] },
};

/** A template's defaults over the base (templates/index.ts declares them). */
export type TemplateDefaults = TemplateOverrides;

/** Locked keys, "section.key", per built-in: shown on and greyed on the settings screen, ignored when saved. */
export type Lock = { key: string; value: unknown; reason: string };

/** Merge: base ← the shop's print darkness ← the template's defaults ← the company's overrides; then the template's locks win. */
export function resolveSettings(defaults: TemplateDefaults | undefined, overrides: TemplateOverrides | null | undefined, locks: readonly Lock[] = [], darkness: Darkness = BASE_SETTINGS.style.darkness): TemplateSettings {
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
    style: { ...BASE_SETTINGS.style, darkness, ...d.style, ...o.style },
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
  return orderKeys(own, s.layout.order).filter((k) => required.includes(k) || !s.layout.hidden.includes(k));
}

/** The company's order of the template's keys; a key it never placed (new in a later version) goes after the one before it in the template's. */
export function orderKeys<K extends string>(own: readonly K[], picked: readonly string[]): K[] {
  const set = new Set<string>(own);
  const out = [...new Set(picked.filter((k) => set.has(k)))] as K[];
  own.forEach((k, i) => {
    if (out.includes(k)) return;
    const prev = own.slice(0, i).reverse().find((p) => out.includes(p));
    out.splice(prev ? out.indexOf(prev) + 1 : 0, 0, k);
  });
  return out;
}

/** The items table's columns in the company's order (same rule as sections); which print is the table's choice. */
export function orderColumns<K extends ColumnKey>(own: readonly K[], s: TemplateSettings): K[] {
  const set = new Set<string>(own);
  const picked = s.layout.columns.filter((k) => set.has(k)) as K[];
  return [...new Set([...picked, ...own])].filter((k) => k === "item" || k === "qty" || k === "amount" || !s.layout.hiddenColumns.includes(k));
}

/** Fields a company can take off the page one by one (the − on the editor's preview). */
export const FIELD_LABEL: Record<string, string> = {
  "seller.branch": "Our branch name", "seller.address": "Our address", "seller.lines": "Extra header lines", "seller.contact": "Our phone and email",
  "seller.taxNo": "Our tax number", "seller.crNo": "Our CR / registration no.", "seller.state": "Our state",
  "meta.date": "Date", "meta.supplyDate": "Supply date", "meta.due": "Due date / reference", "meta.reference": "Reference", "meta.refs": "Other references",
  "meta.placeOfSupply": "Place of supply", "meta.irn": "IRN acknowledgement / e-way bill",
  "party.company": "Customer's company", "party.address": "Customer's address", "party.phone": "Customer's phone", "party.taxNo": "Customer's tax number", "party.state": "Customer's state",
  "details.branch": "Branch (details)", "details.preparedBy": "Prepared by / cashier", "details.status": "Payment status", "details.currency": "Amounts in (currency)",
  "totals.taxSummary": "Tax summary (receipt)",
  "totals.taxable": "Taxable value row", "totals.tax": "Tax row", "totals.itemsTotal": "Items total row", "totals.discount": "Discount row",
  "totals.shipping": "Shipping row", "totals.roundOff": "Round off row", "totals.paid": "Paid row", "totals.due": "Balance due row", "totals.subtotal": "Subtotal row",
  "details.customer": "Customer (receipt)",
};

/** Fields whose − turns off an existing switch (so the side panel's checkbox shows it too). */
export const FIELD_FLAG: Record<string, [keyof TemplateSettings, string]> = {
  "seller.address": ["header", "useBranchAddress"], "seller.taxNo": ["header", "showTaxNo"], "seller.crNo": ["header", "showCrNo"],
  "party.address": ["party", "showAddress"], "party.phone": ["party", "showPhone"], "party.taxNo": ["party", "showTaxNo"],
  "totals.taxSummary": ["totals", "taxSummary"],
};

/** Whether a single field prints: not taken off by the company, unless the template needs it (`need`). */
export function fieldShown(s: TemplateSettings, key: string, need = false): boolean {
  if (need) return true;
  const flag = FIELD_FLAG[key];
  if (flag && (s[flag[0]] as Record<string, unknown>)[flag[1]] === false) return false;
  return !s.layout.hiddenFields.includes(key);
}

/** Sections on the page as rows → columns → sections (top to bottom within a column). */
export type SectionGrid<K extends string = string> = K[][][];

export function toGrid<K extends string>(order: readonly K[], join: readonly string[], stack: readonly string[]): SectionGrid<K> {
  const g: SectionGrid<K> = [];
  for (const k of order) {
    const row = g[g.length - 1];
    if (row && stack.includes(k)) row[row.length - 1]!.push(k);
    else if (row && join.includes(k)) row.push([k]);
    else g.push([[k]]);
  }
  return g;
}

export function fromGrid(g: SectionGrid): { order: string[]; join: string[]; stack: string[] } {
  const order: string[] = [], join: string[] = [], stack: string[] = [];
  g.forEach((row) => row.forEach((cell, c) => cell.forEach((k, i) => { order.push(k); if (i > 0) stack.push(k); else if (c > 0) join.push(k); })));
  return { order, join, stack };
}

const prune = (g: SectionGrid) => g.map((row) => row.filter((cell) => cell.length)).filter((row) => row.length);

export type ArrangePos = "before" | "after" | "left" | "right" | "above" | "below";
/**
 * Drag a section to a new place next to `to`: `before` / `after` its row (a row of its own), `left` / `right` of its
 * column (a new column in that row), `above` / `below` it in its column. Returns the new order, join and stack.
 */
export function arrangeMove(order: readonly string[], join: readonly string[], stack: readonly string[], from: string, to: string, pos: ArrangePos) {
  if (from === to || !order.includes(from) || !order.includes(to)) return { order: [...order], join: [...join], stack: [...stack] };
  const g = prune(toGrid(order, join, stack).map((row) => row.map((cell) => cell.filter((k) => k !== from))));
  const r = g.findIndex((row) => row.some((cell) => cell.includes(to)));
  const c = g[r]!.findIndex((cell) => cell.includes(to));
  const i = g[r]![c]!.indexOf(to);
  if (pos === "before") g.splice(r, 0, [[from]]);
  else if (pos === "after") g.splice(r + 1, 0, [[from]]);
  else if (pos === "left") g[r]!.splice(c, 0, [from]);
  else if (pos === "right") g[r]!.splice(c + 1, 0, [from]);
  else g[r]![c]!.splice(pos === "above" ? i : i + 1, 0, from);
  return fromGrid(g);
}

/** Take a section out of its row: a row of its own, under the row it was in. */
export function arrangeOwnRow(order: readonly string[], join: readonly string[], stack: readonly string[], k: string) {
  const g = toGrid(order, join, stack);
  const r = g.findIndex((row) => row.some((cell) => cell.includes(k)));
  if (r < 0) return { order: [...order], join: [...join], stack: [...stack] };
  const next = prune(g.map((row) => row.map((cell) => cell.filter((x) => x !== k))));
  next.splice(Math.min(r + 1, next.length), 0, [[k]]);
  return fromGrid(next);
}

/** The sections that print, in rows and columns: the grid of every section, then the ones not printed taken out. */
export function sectionGrid<K extends string>(all: readonly K[], shown: readonly K[], s: TemplateSettings): SectionGrid<K> {
  const keep = new Set<string>(shown);
  return prune(toGrid(all, s.layout.join, s.layout.stack).map((row) => row.map((cell) => cell.filter((k) => keep.has(k))))) as SectionGrid<K>;
}
