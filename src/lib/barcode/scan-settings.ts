import { z } from "zod";
import type { ScaleBarcode } from "./scan";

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
// the plain type in scan.ts must stay the same shape as the schema
const _sameShape: ScaleBarcode = {} as z.infer<typeof scaleBarcodeSchema>; void _sameShape;
export const SCALE_BARCODE_OFF: ScaleBarcode = { enabled: false, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };

export function scaleBarcodeOf(settings: Record<string, unknown> | null | undefined): ScaleBarcode {
  const r = scaleBarcodeSchema.safeParse(settings?.scaleBarcode ?? {});
  return r.success ? r.data : SCALE_BARCODE_OFF;
}

