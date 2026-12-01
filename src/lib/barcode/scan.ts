import { z } from "zod";
import Decimal from "decimal.js";
import { isValidGtin } from "./ean";

/**
 * What a scanned code means at the counter (modules/products.md §Scanning). Pure: the POS cart, the Simple POS and the
 * tests share it. Order: the exact barcode, then the exact SKU (any letter case), then a weighing-scale label
 * (item code + weight or price inside the barcode; the code names the item's scale code, else its SKU). IMEI / serial and the name search come after (the POS cart; `services/line-scan.ts` for the sale / purchase forms).
 */

/** Settings › Labels › Weighing-scale labels, kept in `businesses.settings.scaleBarcode`. */
export const scaleBarcodeSchema = z.object({
  enabled: z.boolean().default(false),
  /** the digits every scale label starts with — 21 to 29 (20 is kept for the shop's own generated barcodes) */
  prefix: z.string().trim().regex(/^\d{1,3}$/, "1 to 3 digits").refine((v) => v !== "20" && !v.startsWith("20"), "20 is kept for the shop's own barcodes — use 21 to 29").default("21"),
  /** digits of the item code that follow the prefix (matched to the product's SKU, leading zeros ignored) */
  itemDigits: z.coerce.number().int().min(3, "3 to 7").max(7, "3 to 7").default(5),
  /** digits of the weight or price that follow the item code */
  valueDigits: z.coerce.number().int().min(4, "4 to 6").max(6, "4 to 6").default(5),
  /** how many of those are after the decimal point (12345 with 3 → 12.345) */
  decimals: z.coerce.number().int().min(0).max(3).default(3),
  /** what the scale puts in: the weight, or the pack's price */
  value: z.enum(["weight", "price"]).default("weight"),
}).refine((v) => v.decimals < v.valueDigits, { message: "Fewer decimals than digits", path: ["decimals"] });
export type ScaleBarcode = z.infer<typeof scaleBarcodeSchema>;
export const SCALE_BARCODE_OFF: ScaleBarcode = { enabled: false, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };

export function scaleBarcodeOf(settings: Record<string, unknown> | null | undefined): ScaleBarcode {
  const r = scaleBarcodeSchema.safeParse(settings?.scaleBarcode ?? {});
  return r.success ? r.data : SCALE_BARCODE_OFF;
}

/**
 * Read a scale label: prefix + item code + weight / price (+ an optional check digit). Null when the code is not one —
 * wrong prefix or length, letters, or a 13-digit code whose EAN check digit is wrong (a misread).
 */
export function parseScaleBarcode(code: string, cfg: ScaleBarcode | null | undefined): { itemCode: string; value: number; kind: "weight" | "price" } | null {
  if (!cfg?.enabled) return null;
  const c = code.trim();
  if (!/^\d+$/.test(c) || !c.startsWith(cfg.prefix)) return null;
  const body = cfg.prefix.length + cfg.itemDigits + cfg.valueDigits;
  if (c.length !== body && c.length !== body + 1) return null;
  if (c.length === 13 && !isValidGtin("EAN13", c)) return null;
  const itemCode = c.slice(cfg.prefix.length, cfg.prefix.length + cfg.itemDigits);
  const value = Number(c.slice(cfg.prefix.length + cfg.itemDigits, body)) / 10 ** cfg.decimals;
  if (!(value > 0)) return null;
  return { itemCode, value, kind: cfg.value };
}

/**
 * The quantity a scale label stands for: the weight itself, or the label's price ÷ the price per unit (kg), to 3
 * decimals. 0 when a price label meets an item with no price. Decimal math — never floats (CLAUDE.md).
 */
export function scaleQuantity(hit: { value: number; kind: "weight" | "price" }, unitPrice: Decimal.Value | null | undefined): string {
  const v = new Decimal(hit.value);
  if (hit.kind === "weight") return v.toDecimalPlaces(3).toString();
  const each = new Decimal(unitPrice || 0);
  return each.gt(0) ? v.div(each).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toString() : "0";
}

/** `plu`: the item's code on the label scales (docs/35, variations.scale_plu) — a scale label's item code names it first. */
export type ScanItem = { sku: string; barcode: string | null; plu?: string | null };
export type ScanHit<T> = { via: "barcode" | "sku"; item: T } | { via: "scale"; item: T; value: number; kind: "weight" | "price" };

const noZeros = (v: string) => v.trim().replace(/^0+(?=.)/, "").toLowerCase();

/** The item a scanned code names, or null (then the cart tries IMEI / serial and the name search). */
export function resolveScan<T extends ScanItem>(code: string, items: readonly T[], scale?: ScaleBarcode | null): ScanHit<T> | null {
  const c = code.trim();
  if (!c) return null;
  const byBarcode = items.find((i) => !!i.barcode && i.barcode === c);
  if (byBarcode) return { via: "barcode", item: byBarcode };
  const lc = c.toLowerCase();
  const bySku = items.find((i) => i.sku.toLowerCase() === lc);
  if (bySku) return { via: "sku", item: bySku };
  const s = parseScaleBarcode(c, scale);
  if (s) {
    const want = noZeros(s.itemCode);
    // the scale code (Weighing scales module) first, then the SKU, then a barcode that is just the code
    const item = items.find((i) => !!i.plu && noZeros(i.plu) === want) ?? items.find((i) => noZeros(i.sku) === want) ?? items.find((i) => !!i.barcode && noZeros(i.barcode) === want);
    if (item) return { via: "scale", item, value: s.value, kind: s.kind };
  }
  return null;
}
