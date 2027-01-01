import { z } from "zod";
import { fitScale } from "@/lib/text-width";
import { BARCODE_TYPES, barcodeWidth, isBarcodeType, pickBarcode, type BarcodeType } from "@/lib/barcode";

/**
 * Barcode labels (modules/products.md §Labels): the template (paper, label size, lines), what one label carries, and
 * the ONE layout every output draws from — the preview, the browser print page and the label-printer commands
 * (lib/print/label.ts) all place the same elements at the same millimetres. Pure: no I/O.
 */

// ---------- lines on a label ----------
export const LABEL_FIELDS = ["shop", "name", "variation", "barcode", "price", "mrp", "unitPrice", "sku", "batch", "expiry", "packed", "custom"] as const;
export type LabelField = (typeof LABEL_FIELDS)[number];
export const LABEL_FIELD_LABEL: Record<LabelField, string> = {
  shop: "Shop name", name: "Product name", variation: "Variant", barcode: "Barcode", price: "Price", mrp: "MRP", unitPrice: "Price per kg / L",
  sku: "SKU", batch: "Batch", expiry: "Expiry date", packed: "Packed on", custom: "Your own line",
};
export const FIELD_SIZES = ["S", "M", "L"] as const;
export type FieldSize = (typeof FIELD_SIZES)[number];
const fieldSchema = z.object({ key: z.enum(LABEL_FIELDS), on: z.boolean().default(false), size: z.enum(FIELD_SIZES).default("M"), bold: z.boolean().default(false) });
export type FieldSetting = z.infer<typeof fieldSchema>;

export const DEFAULT_FIELDS: FieldSetting[] = [
  { key: "shop", on: false, size: "S", bold: false },
  { key: "name", on: true, size: "M", bold: true },
  { key: "variation", on: false, size: "S", bold: false },
  { key: "barcode", on: true, size: "M", bold: false },
  { key: "price", on: true, size: "L", bold: true },
  { key: "mrp", on: false, size: "S", bold: false },
  { key: "unitPrice", on: false, size: "S", bold: false },
  { key: "sku", on: false, size: "S", bold: false },
  { key: "batch", on: false, size: "S", bold: false },
  { key: "expiry", on: false, size: "S", bold: false },
  { key: "packed", on: false, size: "S", bold: false },
  { key: "custom", on: false, size: "S", bold: false },
];

/** Every field exactly once, in the saved order; a field the saved list doesn't know is added (off) at the end. */
export function normalizeFields(v: unknown): FieldSetting[] {
  const list = z.array(fieldSchema).safeParse(v);
  const seen = new Set<string>();
  const out = (list.success ? list.data : []).filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)));
  for (const d of DEFAULT_FIELDS) if (!seen.has(d.key)) out.push(list.success && list.data.length ? { ...d, on: false } : d);
  return out;
}

// ---------- the template ----------
const mm = (min: number, max: number, def: number) => z.coerce.number().min(min, `At least ${min} mm`).max(max, `At most ${max} mm`).default(def);
export const labelTemplateSchema = z.object({
  name: z.string().trim().min(1, "Give it a name").max(60),
  /** sheet = a page of labels (A4…); roll = a label printer's roll */
  media: z.enum(["sheet", "roll"]).default("sheet"),
  pageWMm: mm(20, 420, 210), pageHMm: mm(10, 600, 297),
  labelWMm: mm(15, 210, 38), labelHMm: mm(8, 297, 21),
  across: z.coerce.number().int().min(1).max(12).default(1),
  rowsPerPage: z.coerce.number().int().min(1).max(40).default(1),
  topMm: mm(0, 60, 0), leftMm: mm(0, 60, 0), colGapMm: mm(0, 30, 0), rowGapMm: mm(0, 30, 0),
  rollGapMm: mm(0, 20, 2),
  rollMark: z.enum(["gap", "blackmark", "continuous"]).default("gap"),
  barcodeType: z.enum(BARCODE_TYPES).default("C128"),
  showCodeText: z.boolean().default(true),
  priceMode: z.enum(["inc", "exc"]).default("inc"),
  customText: z.preprocess((v) => (v == null || String(v).trim() === "" ? null : String(v).trim()), z.string().max(60).nullable()).default(null),
  fields: z.preprocess(normalizeFields, z.array(fieldSchema)).default(DEFAULT_FIELDS),
});
export type LabelTemplate = z.infer<typeof labelTemplateSchema>;
export type SavedLabelTemplate = LabelTemplate & { id: number; isDefault: boolean };

/** Why this template can't be printed as set, or null. */
export function templateProblem(t: LabelTemplate): { message: string; field: keyof LabelTemplate } | null {
  if (t.media !== "sheet") return null;
  const w = t.leftMm + t.across * t.labelWMm + (t.across - 1) * t.colGapMm;
  if (w > t.pageWMm + 0.5) return { message: `${t.across} labels of ${t.labelWMm} mm don't fit across the ${t.pageWMm} mm page`, field: "across" };
  const h = t.topMm + t.rowsPerPage * t.labelHMm + (t.rowsPerPage - 1) * t.rowGapMm;
  if (h > t.pageHMm + 0.5) return { message: `${t.rowsPerPage} rows of ${t.labelHMm} mm don't fit down the ${t.pageHMm} mm page`, field: "rowsPerPage" };
  return null;
}

/** The printed page: a sheet is its paper; a roll's page is one row of labels (with the liner's side margin). */
export function pageOf(t: LabelTemplate): { wMm: number; hMm: number; perPage: number; rows: number } {
  if (t.media === "sheet") return { wMm: t.pageWMm, hMm: t.pageHMm, perPage: t.across * t.rowsPerPage, rows: t.rowsPerPage };
  return { wMm: round2(2 * t.leftMm + t.across * t.labelWMm + (t.across - 1) * t.colGapMm), hMm: t.labelHMm, perPage: t.across, rows: 1 };
}
export const pagesFor = (t: LabelTemplate, labels: number) => Math.ceil(labels / pageOf(t).perPage);
const round2 = (n: number) => Math.round(n * 100) / 100;

const base = (name: string, p: Partial<LabelTemplate>): LabelTemplate => labelTemplateSchema.parse({ name, ...p });
/** Ready-made sizes, offered when a shop has no template yet (Settings › Labels › Add ready-made sizes). */
export const LABEL_PRESETS: Array<{ key: string; hint: string; template: LabelTemplate }> = [
  { key: "a4-65", hint: "A4 sheet · 5 × 13 · 38 × 21 mm", template: base("A4 — 65 labels (38 × 21 mm)", { media: "sheet", labelWMm: 38.1, labelHMm: 21.2, across: 5, rowsPerPage: 13, topMm: 10.7, leftMm: 4.75, colGapMm: 2.5, rowGapMm: 0 }) },
  { key: "a4-40", hint: "A4 sheet · 4 × 10 · 48.5 × 25.4 mm", template: base("A4 — 40 labels (48.5 × 25.4 mm)", { media: "sheet", labelWMm: 48.5, labelHMm: 25.4, across: 4, rowsPerPage: 10, topMm: 21.5, leftMm: 8, colGapMm: 0, rowGapMm: 0 }) },
  { key: "a4-24", hint: "A4 sheet · 3 × 8 · 64 × 34 mm", template: base("A4 — 24 labels (64 × 34 mm)", { media: "sheet", labelWMm: 64, labelHMm: 33.9, across: 3, rowsPerPage: 8, topMm: 12.9, leftMm: 6.5, colGapMm: 2.5, rowGapMm: 0 }) },
  { key: "a4-21", hint: "A4 sheet · 3 × 7 · 63.5 × 38.1 mm", template: base("A4 — 21 labels (63.5 × 38.1 mm)", { media: "sheet", labelWMm: 63.5, labelHMm: 38.1, across: 3, rowsPerPage: 7, topMm: 15.1, leftMm: 7.2, colGapMm: 2.5, rowGapMm: 0 }) },
  { key: "roll-38x25", hint: "Label roll · one across", template: base("Roll 38 × 25 mm", { media: "roll", labelWMm: 38, labelHMm: 25, across: 1 }) },
  { key: "roll-2up-38x25", hint: "Label roll · two across", template: base("Roll 2-up 38 × 25 mm", { media: "roll", labelWMm: 38, labelHMm: 25, across: 2, colGapMm: 2, leftMm: 1 }) },
  { key: "roll-50x25", hint: "Label roll · one across", template: base("Roll 50 × 25 mm", { media: "roll", labelWMm: 50, labelHMm: 25, across: 1 }) },
  { key: "roll-50x30", hint: "Label roll · one across", template: base("Roll 50 × 30 mm", { media: "roll", labelWMm: 50, labelHMm: 30, across: 1 }) },
  { key: "roll-100x50", hint: "Label roll · one across · shipping size", template: base("Roll 100 × 50 mm", { media: "roll", labelWMm: 100, labelHMm: 50, across: 1, fields: DEFAULT_FIELDS.map((f) => (f.key === "shop" || f.key === "sku" ? { ...f, on: true } : f)) }) },
];
/** Used on the label screen while a shop has no template of its own. */
export const FALLBACK_TEMPLATE: LabelTemplate = LABEL_PRESETS.find((p) => p.key === "roll-50x25")!.template;

/**
 * The single layout this app had before templates (`businesses.settings.labels`: media, widthMm, heightMm, perRow,
 * gapMm, marginMm, fields[]) as a template — the first load of a shop's templates turns it into "Shop labels".
 */
export function legacyToTemplate(v: unknown): LabelTemplate | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const n = (k: string, d: number) => (Number.isFinite(Number(o[k])) && o[k] != null ? Number(o[k]) : d);
  if (o.widthMm == null && o.heightMm == null && o.media == null && o.fields == null) return null;
  const media = o.media === "roll" ? "roll" : "sheet";
  const w = n("widthMm", 50), h = n("heightMm", 25), gap = n("gapMm", 2), margin = n("marginMm", 5), across = media === "roll" ? 1 : Math.max(1, Math.round(n("perRow", 4)));
  const old = new Set(Array.isArray(o.fields) ? o.fields.map(String) : ["name", "price", "barcode", "sku"]);
  const on = (k: LabelField) => (k === "shop" ? old.has("business") : k === "expiry" ? old.has("batch") : old.has(k));
  const r = labelTemplateSchema.safeParse({
    name: "Shop labels", media, labelWMm: w, labelHMm: h, across,
    rowsPerPage: media === "sheet" ? Math.max(1, Math.floor((297 - 2 * margin + gap) / (h + gap))) : 1,
    topMm: media === "sheet" ? margin : 0, leftMm: media === "sheet" ? margin : 0, colGapMm: media === "sheet" ? gap : 0, rowGapMm: media === "sheet" ? gap : 0,
    fields: DEFAULT_FIELDS.map((f) => ({ ...f, on: on(f.key) })),
  });
  return r.success ? r.data : null;
}

// ---------- what one label carries ----------
export type LabelItem = {
  /** distinct per row of the label run (a product can be there twice with two batches) */
  key: string;
  variationId: number | null;
  product: string;
  variation: string | null;
  sku: string | null;
  /** what the barcode holds: the barcode, else the SKU; an IMEI for a serial label */
  code: string;
  /** the product's own barcode type (products.barcode_type) when it is not the plain default */
  barcodeType?: BarcodeType | null;
  priceInc: string; priceExc: string;
  mrp?: string | null;
  unit?: string | null;
  /** sold by weight / volume: the price is already per kg / L */
  byWeight?: boolean;
  batch?: string | null; expiry?: string | null; packed?: string | null;
};
export type LabelContext = { shop: string; sym: string };

const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : iso || "");
const money2 = (v: string | number) => { const n = Number(v); return Number.isFinite(n) ? n.toFixed(2) : "0.00"; };
const WEIGH_UNIT = /^(kg|kgs|g|gm|gms|l|ltr|litre|liter|ml)$/i;

/** The words of one line, or "" when this label has nothing for it (the line is then left out). */
export function fieldText(key: LabelField, item: LabelItem, t: LabelTemplate, ctx: LabelContext): string {
  const variantShown = t.fields.some((f) => f.key === "variation" && f.on);
  switch (key) {
    case "shop": return ctx.shop;
    case "name": return variantShown || !item.variation ? item.product : `${item.product} - ${item.variation}`;
    case "variation": return item.variation ?? "";
    case "price": return `${ctx.sym}${money2(t.priceMode === "exc" ? item.priceExc : item.priceInc)}${t.priceMode === "exc" ? " + tax" : ""}`;
    case "mrp": return item.mrp && Number(item.mrp) > 0 ? `MRP ${ctx.sym}${money2(item.mrp)}` : "";
    case "unitPrice": return item.byWeight || (item.unit && WEIGH_UNIT.test(item.unit.trim())) ? `${ctx.sym}${money2(t.priceMode === "exc" ? item.priceExc : item.priceInc)} / ${item.unit ?? "kg"}` : "";
    case "sku": return item.sku ? `SKU ${item.sku}` : "";
    case "batch": return item.batch ? `Batch ${item.batch}` : "";
    case "expiry": return item.expiry ? `Exp ${day(item.expiry)}` : "";
    case "packed": return item.packed ? `Pkd ${day(item.packed)}` : "";
    case "custom": return t.customText ?? "";
    case "barcode": return "";
  }
}

// ---------- the layout ----------
export type LabelEl =
  | { kind: "text"; xMm: number; yMm: number; wMm: number; hMm: number; text: string; bold: boolean; mono?: boolean; /** none = centred */ align?: "left" | "right" }
  /** a filled strip: a line, or one side of a box (repair print layouts) */
  | { kind: "rule"; xMm: number; yMm: number; wMm: number; hMm: number }
  | { kind: "bar"; xMm: number; yMm: number; wMm: number; hMm: number; type: BarcodeType; value: string; modules: number };
export type LabelLayout = { els: LabelEl[]; warnings: string[] };

const PAD_X = 1.5, PAD_Y = 1, LINE = 1.2;
const SIZE: Record<FieldSize, number> = { S: 0.8, M: 1, L: 1.3 };
/** bars thinner than this often don't scan (thermal and laser) */
export const MIN_MODULE_MM = 0.25;
/** …and under this the code simply doesn't fit */
const TOO_LONG_MM = 0.17;

/** One line of words on a label. */
export type LabelLine = { text: string; size: FieldSize; bold: boolean };
/**
 * What a label carries, in order — lines and (at most) one barcode. Product labels build it from the template's
 * fields (`layoutLabel`); other labels (used-phone price tag, repair job sticker — lib/label-kinds.ts) build their own
 * and are placed by the same code (`layoutContent`), so they print the same way on paper and on a label printer.
 * `qrSide`: a QR code goes on the left with the lines beside it (on a label wider than it is tall).
 */
export type LabelContent = {
  rows: Array<{ line: LabelLine } | { bar: { want: BarcodeType; code: string } }>;
  showCodeText?: boolean;
  qrSide?: boolean;
};
type Row = { line: LabelLine } | { bar: true };

/**
 * Where everything goes on one label, in mm from its top-left corner. Lines stack in the template's order; the barcode
 * takes the height the words leave. Also says what is wrong with this label (no code, bars too thin, not an EAN…).
 */
export function layoutLabel(item: LabelItem, t: LabelTemplate, ctx: LabelContext): LabelLayout {
  const warnings: string[] = [];
  const rows: Row[] = [];
  let picked: ReturnType<typeof pickBarcode> | null = null;
  for (const f of t.fields) {
    if (!f.on) continue;
    if (f.key === "barcode") {
      if (!item.code.trim()) { warnings.push("No barcode or SKU to print"); continue; }
      const want = item.barcodeType && isBarcodeType(item.barcodeType) && item.barcodeType !== "C128" ? item.barcodeType : t.barcodeType;
      picked = pickBarcode(want, item.code);
      if (picked.warning) warnings.push(picked.warning);
      if (picked.value) rows.push({ bar: true });
      continue;
    }
    const text = fieldText(f.key, item, t, ctx);
    if (text) rows.push({ line: { text, size: f.size, bold: f.bold } });
  }
  return placeRows(rows, picked, t.showCodeText, t, warnings, false);
}

/** A label built by its own code (lib/label-kinds.ts) placed on a template's label — the same rules as `layoutLabel`. */
export function layoutContent(c: LabelContent, t: LabelTemplate): LabelLayout {
  const warnings: string[] = [];
  const rows: Row[] = [];
  let picked: ReturnType<typeof pickBarcode> | null = null;
  for (const r of c.rows) {
    if ("line" in r) { if (r.line.text) rows.push(r); continue; }
    if (picked || !r.bar.code.trim()) continue;
    picked = pickBarcode(r.bar.want, r.bar.code);
    if (picked.warning) warnings.push(picked.warning);
    if (picked.value) rows.push({ bar: true });
  }
  return placeRows(rows, picked, c.showCodeText ?? t.showCodeText, t, warnings, !!c.qrSide);
}

function placeRows(rows: Row[], picked: ReturnType<typeof pickBarcode> | null, showCodeText: boolean, t: LabelTemplate, warnings: string[], qrSide: boolean): LabelLayout {
  const innerW = t.labelWMm - 2 * PAD_X, innerH = t.labelHMm - 2 * PAD_Y;
  const fs = Math.max(1.8, Math.min(3.4, t.labelHMm / 9));
  if (qrSide && picked && picked.type === "QR" && innerW >= innerH * 1.4) return placeQrSide(rows, picked, t, warnings, fs);
  const codeText = picked && picked.type !== "QR" && showCodeText;
  const wordsH = (k: number) => rows.reduce((a, r) => a + ("line" in r ? fs * SIZE[r.line.size] * LINE * k : 0), 0) + (codeText ? fs * 0.85 * LINE * k : 0);
  const minBar = picked ? (picked.type === "QR" ? Math.min(innerW, 9) : 4) : 0;
  // too many lines for the height: the words shrink (down to 60%) so the barcode keeps a height that scans
  let k = 1;
  if (wordsH(1) + minBar > innerH) k = Math.max(0.6, (innerH - minBar) / wordsH(1));
  if (wordsH(k) + minBar > innerH + 0.05) warnings.push("Too many lines for this label — some will be cut off");
  const barH = picked ? Math.max(minBar, innerH - wordsH(k)) : 0;
  const total = wordsH(k) + barH;
  let y = PAD_Y + Math.max(0, (innerH - total) / 2);
  const els: LabelEl[] = [];
  for (const r of rows) {
    if ("line" in r) {
      const h = fs * SIZE[r.line.size] * k;
      els.push({ kind: "text", xMm: PAD_X, yMm: round2(y + (h * LINE - h) / 2), wMm: round2(innerW), hMm: round2(h), text: r.line.text, bold: r.line.bold });
      y += h * LINE;
      continue;
    }
    const b = picked!;
    const modules = barcodeWidth(b);
    if (b.type === "QR") {
      const side = Math.min(innerW, barH);
      if (side / modules < MIN_MODULE_MM) warnings.push("The QR code is too small to scan on this label");
      els.push({ kind: "bar", xMm: round2(PAD_X + (innerW - side) / 2), yMm: round2(y), wMm: round2(side), hMm: round2(side), type: b.type, value: b.value, modules });
      y += barH;
      continue;
    }
    // bars as wide as the label allows, but no wider than 0.5 mm a module (a short code is not stretched)
    const w = Math.min(innerW, modules * 0.5);
    const moduleMm = w / modules;
    if (moduleMm < TOO_LONG_MM) warnings.push("The code is too long for this label — use a wider label or a shorter code");
    else if (moduleMm < MIN_MODULE_MM) warnings.push(`Bars are thinner than ${MIN_MODULE_MM} mm — they may not scan`);
    els.push({ kind: "bar", xMm: round2(PAD_X + (innerW - w) / 2), yMm: round2(y), wMm: round2(w), hMm: round2(barH), type: b.type, value: b.value, modules });
    y += barH;
    if (codeText) {
      const h = fs * 0.85 * k;
      els.push({ kind: "text", xMm: PAD_X, yMm: round2(y + (h * LINE - h) / 2), wMm: round2(innerW), hMm: round2(h), text: b.value, bold: false, mono: true });
      y += h * LINE;
    }
  }
  return { els, warnings: [...new Set(warnings)] };
}

/** QR on the left (as tall as the label allows, at most 45% of its width), the lines beside it, left-aligned. */
function placeQrSide(rows: Row[], picked: ReturnType<typeof pickBarcode>, t: LabelTemplate, warnings: string[], fs: number): LabelLayout {
  const innerW = t.labelWMm - 2 * PAD_X, innerH = t.labelHMm - 2 * PAD_Y;
  const modules = barcodeWidth(picked);
  const side = Math.min(innerH, innerW * 0.45);
  if (side / modules < MIN_MODULE_MM) warnings.push("The QR code is too small to scan on this label");
  const els: LabelEl[] = [{ kind: "bar", xMm: PAD_X, yMm: round2(PAD_Y + (innerH - side) / 2), wMm: round2(side), hMm: round2(side), type: "QR", value: picked.value, modules }];
  const x = PAD_X + side + 1, w = innerW - side - 1;
  const lines = rows.filter((r): r is { line: LabelLine } => "line" in r);
  const wordsH = (k: number) => lines.reduce((a, r) => a + fs * SIZE[r.line.size] * LINE * k, 0);
  let k = 1;
  if (wordsH(1) > innerH) k = Math.max(0.6, innerH / wordsH(1));
  if (wordsH(k) > innerH + 0.05) warnings.push("Too many lines for this label — some will be cut off");
  let y = PAD_Y + Math.max(0, (innerH - wordsH(k)) / 2);
  for (const r of lines) {
    // a long line gets smaller letters, so the job no. and the model are not cut
    const full = fs * SIZE[r.line.size] * k, h = full * fitScale(r.line.text, r.line.bold, full, w, 0.7);
    els.push({ kind: "text", xMm: round2(x), yMm: round2(y + (full * LINE - h) / 2), wMm: round2(w), hMm: round2(h), text: r.line.text, bold: r.line.bold, align: "left" });
    y += full * LINE;
  }
  return { els, warnings: [...new Set(warnings)] };
}

/** A label whose elements are already placed (a used-phone tag, a repair sticker): drawn and printed as they are. */
export type PlacedLabel = { key: string; els: LabelEl[] };
export const isPlacedLabel = (x: object): x is PlacedLabel => "els" in x && Array.isArray((x as PlacedLabel).els);

// ---------- a label run (the label screen → the print page) ----------
export const MAX_LABELS_PER_ITEM = 500;
export const MAX_RUN_ITEMS = 200;
export const labelRunItemSchema = z.object({
  key: z.string().max(60), variationId: z.number().int().nullable(), product: z.string().max(300), variation: z.string().max(200).nullable(), sku: z.string().max(120).nullable(),
  code: z.string().max(200), barcodeType: z.enum(BARCODE_TYPES).nullable().optional(), priceInc: z.string().max(30), priceExc: z.string().max(30),
  mrp: z.string().max(30).nullable().optional(), unit: z.string().max(30).nullable().optional(), byWeight: z.boolean().optional(),
  batch: z.string().max(80).nullable().optional(), expiry: z.string().max(20).nullable().optional(), packed: z.string().max(20).nullable().optional(),
  qty: z.coerce.number().int().min(0).max(MAX_LABELS_PER_ITEM),
});
export type LabelRunItem = z.infer<typeof labelRunItemSchema>;
/** Exactly what the preview shows: the template as changed for this print, and the rows. */
export const labelRunSchema = z.object({ template: labelTemplateSchema, items: z.array(labelRunItemSchema).max(MAX_RUN_ITEMS) });
export type LabelRun = z.infer<typeof labelRunSchema>;

/** Where a run waits for its print tab (same browser, same site). */
export const labelRunStorageKey = (id: string) => `labels.run.${id}`;

/** `vid:qty,vid:qty` — a plain link's `items` param (variation ids are not personal data). */
export function encodeLabelItems(items: Array<{ variationId: number; qty: number }>) {
  return items.filter((i) => i.qty > 0).map((i) => `${i.variationId}:${Math.min(MAX_LABELS_PER_ITEM, Math.floor(i.qty))}`).join(",");
}
export function decodeLabelItems(v: string | null | undefined): Array<{ variationId: number; qty: number }> {
  return (v ?? "").split(",").map((p) => p.split(":").map(Number)).filter(([id, q]) => Number.isInteger(id) && id! > 0 && Number.isInteger(q) && q! > 0)
    .map(([variationId, qty]) => ({ variationId: variationId!, qty: Math.min(qty!, MAX_LABELS_PER_ITEM) })).slice(0, MAX_RUN_ITEMS);
}

/** What goes in the barcode: the variation's own barcode, else its SKU. */
export const barcodeValue = (v: { barcode?: string | null; sku?: string | null }) => (v.barcode?.trim() || v.sku?.trim() || "");
