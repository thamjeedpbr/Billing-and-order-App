/**
 * Sale screen preferences kept in `businesses.settings.sales` (Settings → Business profile). Client-safe: the POS and
 * the sale table read it from props. Unknown / missing values fall back to the defaults below.
 */
export type DiscountKind = "" | "fixed" | "percentage";

/** Optional columns of the sale table view. Product / item, qty and line total are always shown. */
export const SALE_COLUMNS = [
  { key: "unit_price", label: "Unit price", hint: "Hidden: the item's list price is used (shown anyway for custom items)" },
  { key: "tax_mode", label: "Tax mode (Inc / Exc)", hint: "Hidden: prices are taken as tax-inclusive" },
  { key: "discount", label: "Line discount", hint: "Hidden: new items get no per-item discount (the bill discount still works)" },
  { key: "tax", label: "Tax", hint: "Hidden: each item's own tax category applies" },
] as const;
export type SaleColumn = (typeof SALE_COLUMNS)[number]["key"];

export type SaleUiSettings = {
  columns: Record<SaleColumn, boolean>;
  /** Discount type a new line starts with in the sale table view. */
  lineDiscount: DiscountKind;
  /** Bill discount type a new invoice starts with in the sale table view. */
  billDiscount: DiscountKind;
  /** Bill discount type a new POS bill starts with. */
  posBillDiscount: DiscountKind;
};

const kind = (v: unknown, d: DiscountKind): DiscountKind => (v === "fixed" || v === "percentage" || v === "" ? v : d);

export function saleUiSettings(settings: unknown): SaleUiSettings {
  const sales = ((settings as Record<string, unknown> | null)?.sales ?? {}) as Record<string, unknown>;
  const cols = (sales.columns ?? {}) as Record<string, unknown>;
  const disc = (sales.discount_defaults ?? {}) as Record<string, unknown>;
  return {
    columns: Object.fromEntries(SALE_COLUMNS.map((c) => [c.key, cols[c.key] !== false])) as Record<SaleColumn, boolean>,
    lineDiscount: kind(disc.line, "fixed"),
    billDiscount: kind(disc.bill, "fixed"),
    posBillDiscount: kind(disc.pos_bill, "fixed"),
  };
}
