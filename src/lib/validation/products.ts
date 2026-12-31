import { z } from "zod";

const optStr = z.preprocess((v) => (v === "" || v == null ? null : String(v).trim()), z.string().nullable());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().nullable());
const optNum = z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().nullable());
const num0 = z.preprocess((v) => (v === "" || v == null ? 0 : Number(v)), z.number().min(0));
const bool = z.preprocess((v) => v === "on" || v === true || v === "true", z.boolean());

export const variationInputSchema = z.object({
  id: optInt,
  name: z.string().trim().default("DEFAULT"),
  sku: optStr,
  attributeValues: z.record(z.string(), z.string()).default({}),
  purchasePriceExc: num0,
  sellPriceInc: num0,
  barcode: optStr,
  // Variants of a single product (rows after the first): follow the core item's price / stock unless switched to own.
  // The form always posts these as "true" / "false"; a missing value keeps the old behaviour (own price and stock).
  ownPrice: z.preprocess((v) => v == null || v === "" ? true : v === "on" || v === true || v === "true", z.boolean()),
  ownStock: z.preprocess((v) => v == null || v === "" ? true : v === "on" || v === true || v === "true", z.boolean()),
  isFeatured: z.preprocess((v) => v === "on" || v === true || v === "true", z.boolean()), // ★ Featured on the POS
  groupPrices: z.record(z.string(), z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().min(0).nullable())).default({}), // priceGroupId → price inc tax
});

export const productSchema = z.object({
  name: z.string().trim().min(1, "Required"),
  /** the name in Arabic (bilingual bills, search); blank = none */
  nameAr: z.preprocess((v) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, 200)), z.string().nullable()).default(null),
  type: z.enum(["single", "variable"]).default("single"),
  sku: optStr,
  unitId: z.coerce.number().int().positive("Unit is required"),
  orderUnit: optStr,
  brandId: optInt, categoryId: optInt, subCategoryId: optInt,
  /** a brand to add when brandId is blank (barcode lookup found a brand the shop doesn't have yet); needs product.brands.manage */
  brandName: z.preprocess((v) => (v === "" || v == null ? null : String(v).trim().slice(0, 80)), z.string().nullable()).default(null),
  /** picture from the barcode lookup (https only); blank keeps the product's picture as it is */
  imageUrl: z.preprocess((v) => (v === "" || v == null ? null : String(v).trim()), z.string().max(1000).regex(/^https:\/\/\S+$/, "Not a picture link").nullable()).default(null),
  taxCategoryId: optInt,
  taxMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  hsnCode: optStr,
  /** the barcode kind on this product's labels; C128 = whatever the label template says (modules/products.md §Labels) */
  barcodeType: z.preprocess((v) => (v === "" || v == null ? "C128" : v), z.enum(["C128", "EAN13", "EAN8", "UPCA", "C39", "QR"])).default("C128"),
  manageStock: bool,
  stockFromVariationId: optInt,
  stockFromFactor: z.preprocess((v) => (v === "" || v == null ? 1 : v), z.coerce.number().positive("Must be more than 0").max(1000)),
  alertQuantity: optNum,
  trackBatches: bool, trackExpiry: bool,
  expiryPeriod: optInt, expiryPeriodUnit: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["days", "months"]).nullable()), // hidden (not submitted) when stock is not tracked
  soldByWeight: bool,
  requiresProcessing: bool,
  processingType: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["cutting", "cooking", "packing"]).nullable()), // hidden (not submitted) when the product skips the kitchen
  processingStationId: optInt,
  preparationTimeMinutes: optInt,
  qtyEditableInKitchen: bool,
  kitchenQtyTolerancePercent: optNum,
  packingCharge: optNum,
  reorderLevel: optNum, reorderQuantity: optNum,
  notForSelling: bool,
  isActive: bool,
  description: optStr,
  // docs/35 — Weighing scales module: only when the form showed its fields (`scaleFields` = "1"); otherwise left as stored
  scaleFields: z.preprocess((v) => v === "1" || v === true, z.boolean()).default(false),
  scaleOn: bool.default(false),
  scalePlu: optStr.default(null),
  scaleShelfDays: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().min(0, "0 or more").max(999, "Up to 999").nullable()).default(null),
  // docs/41 — QR menu: only when the form showed its switch (`qrMenuFields` = "1")
  qrMenuFields: z.preprocess((v) => v === "1" || v === true, z.boolean()).default(false),
  qrMenuOn: bool.default(false),
  variations: z.array(variationInputSchema).min(1, "At least one variation"),
});
export type ProductInput = z.infer<typeof productSchema>;
export type VariationInput = z.infer<typeof variationInputSchema>;
