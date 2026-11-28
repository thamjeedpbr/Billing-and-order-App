/**
 * Price update file shape (modules/pricing.md §Price update), shared by the screen (export / read the file) and the
 * server (check / apply). Pure: no I/O.
 *
 * Columns: Name · Variation · SKU · Category · Brand · Purchase price (exc tax) · Selling price (inc tax) · one per
 * price group ("<group> (price group)"). Only SKU, the two prices and the group columns are read back; rows match on
 * SKU. A missing column is left alone; a blank price cell is left as it is, a blank price-group cell means "no special
 * price" (the default price applies), as the export writes it.
 */
export const PRICE_HEAD = {
  name: "Name", variation: "Variation", sku: "SKU", category: "Category", brand: "Brand",
  purchase: "Purchase price (exc tax)", sell: "Selling price (inc tax)",
} as const;
export const GROUP_SUFFIX = " (price group)";

/** What a column of an uploaded file is: SKU, a base price, a price group (`g:<id>`) or ignored (""). */
export type PriceColumn = "sku" | "purchase" | "sell" | `g:${number}` | "";

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");
const SKU = new Set(["sku", "item code", "code"]);
const PURCHASE = new Set([norm(PRICE_HEAD.purchase), "purchase price", "purchase", "cost", "cost price", "purchase price exc tax", "purchase_price"]);
const SELL = new Set([norm(PRICE_HEAD.sell), "selling price", "sell price", "price", "selling price inc tax", "selling_price", "mrp"]);

/** Map a header row to columns. Group columns match the group name, with or without " (price group)". Each target once. */
export function mapPriceHeader(header: string[], groups: Array<{ id: number; name: string }>): PriceColumn[] {
  const byName = new Map(groups.map((g) => [norm(g.name), g.id]));
  const used = new Set<string>();
  return header.map((h) => {
    const k = norm(h);
    let c: PriceColumn = "";
    if (SKU.has(k)) c = "sku";
    else if (PURCHASE.has(k)) c = "purchase";
    else if (SELL.has(k)) c = "sell";
    else {
      const g = byName.get(k.endsWith(norm(GROUP_SUFFIX)) ? k.slice(0, -norm(GROUP_SUFFIX).length).trim() : k);
      if (g) c = `g:${g}`;
    }
    if (!c || used.has(c)) return "";
    used.add(c); return c;
  });
}

/** Header of the export file. */
export function priceFileHeader(groups: Array<{ name: string }>, withPurchase: boolean): string[] {
  return [PRICE_HEAD.name, PRICE_HEAD.variation, PRICE_HEAD.sku, PRICE_HEAD.category, PRICE_HEAD.brand, ...(withPurchase ? [PRICE_HEAD.purchase] : []), PRICE_HEAD.sell, ...groups.map((g) => g.name + GROUP_SUFFIX)];
}

/** A price as typed (in the grid or a file): "" or a plain non-negative number; commas, spaces and a leading currency sign ("₹", "$", "Rs.") are dropped — letters make it not a price. */
export function cleanPrice(v: string | number | null | undefined): { ok: true; value: string } | { ok: false } {
  if (v == null) return { ok: true, value: "" };
  const t = String(v).replace(/[,\s]/g, "").replace(/^(?:rs\.?|inr|[^\p{L}\p{N}.-]{1,3})/iu, "");
  if (t === "") return { ok: true, value: "" };
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return { ok: false };
  return { ok: true, value: t };
}
