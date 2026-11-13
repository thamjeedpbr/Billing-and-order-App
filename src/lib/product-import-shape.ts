/** Product CSV import columns (modules/products.md §Import). Pure: the wizard and services/product-import.ts read it. */
export const IMPORT_COLUMNS = ["name", "sku", "barcode", "unit", "category", "brand", "tax", "hsn", "purchase_price", "selling_price", "alert_qty", "manage_stock", "opening_qty", "description"] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export type ProductImportRow = Partial<Record<ImportColumn, string>>;
export const IMPORT_COLUMN_LABEL: Record<ImportColumn, string> = {
  name: "Name *", sku: "SKU", barcode: "Barcode", unit: "Unit *", category: "Category", brand: "Brand", tax: "Tax", hsn: "HSN",
  purchase_price: "Purchase price (exc tax)", selling_price: "Selling price (inc tax)", alert_qty: "Alert qty", manage_stock: "Track stock (yes/no)", opening_qty: "Opening qty", description: "Description",
};
/** The downloadable sample (header + two rows). */
export const SAMPLE_ROWS: string[][] = [
  [...IMPORT_COLUMNS],
  ["Basmati Rice 5kg", "RICE-5KG", "8901234567890", "pcs", "Grocery", "India Gate", "GST 5%", "1006", "380", "450", "5", "yes", "20", "Long grain"],
  ["Phone screen fitting", "SRV-SCREEN", "", "pcs", "Services", "", "", "", "0", "300", "", "no", "", "Labour"],
];

