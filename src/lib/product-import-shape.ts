/** Product import columns (Excel or CSV) (modules/products.md §Import). Pure: the wizard and services/product-import.ts read it. */
export const IMPORT_COLUMNS = ["name", "name_ar", "sku", "barcode", "unit", "category", "brand", "tax", "hsn", "purchase_price", "selling_price", "alert_qty", "manage_stock", "opening_qty", "description"] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export type ProductImportRow = Partial<Record<ImportColumn, string>>;
export const IMPORT_COLUMN_LABEL: Record<ImportColumn, string> = {
  name: "Name *", name_ar: "Name in Arabic", sku: "SKU", barcode: "Barcode", unit: "Unit *", category: "Category", brand: "Brand", tax: "Tax", hsn: "HSN",
  purchase_price: "Purchase price (exc tax)", selling_price: "Selling price (inc tax)", alert_qty: "Alert qty", manage_stock: "Track stock (yes/no)", opening_qty: "Opening qty", description: "Description",
};
/** The downloadable sample (header + two rows). */
export const SAMPLE_ROWS: string[][] = [
  [...IMPORT_COLUMNS],
  ["Basmati Rice 5kg", "أرز بسمتي 5 كغ", "RICE-5KG", "8901234567890", "pcs", "Grocery", "India Gate", "GST 5%", "1006", "380", "450", "5", "yes", "20", "Long grain"],
  ["Phone screen fitting", "", "SRV-SCREEN", "", "pcs", "Services", "", "", "", "0", "300", "", "no", "", "Labour"],
];


/** Other header names the wizard matches to each column automatically (case-insensitive). */
export const IMPORT_ALIASES: Record<ImportColumn, string[]> = {
  name: ["name", "product", "item", "product name"], name_ar: ["name_ar", "name in arabic", "arabic name", "name arabic", "product name arabic", "productnamearabic", "arabic"], sku: ["sku", "code", "item code", "part no", "part no.", "part number", "part code"], barcode: ["barcode", "ean", "upc"], unit: ["unit", "uom"],
  category: ["category"], brand: ["brand", "make"], tax: ["tax", "gst", "tax rate", "tax category"], hsn: ["hsn", "sac"],
  purchase_price: ["purchase price", "purchase_price", "cost", "cost price", "cost_price"], selling_price: ["selling price", "selling_price", "price", "mrp", "sale price", "sell price"],
  alert_qty: ["alert qty", "alert_qty", "minimum stock", "minimum_stock_level", "reorder"], manage_stock: ["manage_stock", "track stock", "stock tracked", "manage stock"],
  opening_qty: ["opening qty", "opening_qty", "opening stock", "current_stock", "stock", "qty"], description: ["description", "details", "note"],
};

/**
 * Field guide shown on /products/import and copied in modules/products.md §Import. Keep it in step with
 * `checkImportRows` in services/product-import.ts.
 * required: "yes" = every new product needs it · "no" = optional.
 */
export type ImportColumnDoc = { required: "yes" | "no"; what: string; format: string; example: string; blank: string; update: string };
export const IMPORT_COLUMN_DOCS: Record<ImportColumn, ImportColumnDoc> = {
  name: { required: "yes", what: "The product name staff see when billing and that prints on bills and labels.", format: "Text, up to 200 characters.", example: "Basmati Rice 5kg", blank: "Row is rejected (Name is missing).", update: "Blank keeps the current name." },
  name_ar: { required: "no", what: "The product name in Arabic. Bilingual bills print it under the name, and search finds it.", format: "Text, up to 200 characters.", example: "أرز بسمتي 5 كغ", blank: "No Arabic name.", update: "Blank keeps the current Arabic name." },
  sku: { required: "no", what: "Your own item code. Used to search, on labels, and to find the product again when you update by SKU.", format: "Text. Must be unique — in the file and in the shop (capital and small letters count as the same).", example: "RICE-5KG", blank: "A code is made for you from the shop's SKU prefix (e.g. P00042).", update: "Tells the import which product to update." },
  barcode: { required: "no", what: "The barcode printed on the pack, so the scanner finds the item on POS, sales and purchases.", format: "Text or digits (EAN / UPC / any code). Must be unique in the file and in the shop. Keep leading zeros — format the column as Text in Excel.", example: "8901234567890", blank: "No barcode; search by name or SKU.", update: "Blank keeps the current barcode." },
  unit: { required: "yes", what: "How the item is counted and sold (pieces, kg, litre…).", format: "The name or short name of a unit that already exists under Products › Units.", example: "pcs", blank: "Row is rejected (Unit is missing).", update: "Blank keeps the current unit." },
  category: { required: "no", what: "Groups products for the POS, filters and reports.", format: "The name of a category under Products › Categories. A new name is a problem unless \"Create missing categories and brands\" is ticked.", example: "Grocery", blank: "No category.", update: "Blank keeps the current category." },
  brand: { required: "no", what: "The maker or brand, for filters and reports.", format: "The name of a brand under Products › Brands. A new name is a problem unless \"Create missing categories and brands\" is ticked.", example: "India Gate", blank: "No brand.", update: "Blank keeps the current brand." },
  tax: { required: "no", what: "Which tax is charged when the item is sold or bought.", format: "The exact name of a tax under Settings › Taxes. Write none (or no / 0) for no tax.", example: "GST 5%", blank: "No tax on a new product.", update: "Blank keeps the current tax; none removes it." },
  hsn: { required: "no", what: "HSN / SAC code printed on tax invoices.", format: "Text or digits.", example: "1006", blank: "No HSN code.", update: "Blank keeps the current code." },
  purchase_price: { required: "no", what: "What you pay the supplier for one unit, before tax. Used for profit, stock value and the cost of opening stock.", format: "A number, 0 or more. Commas and a leading currency sign are fine (₹1,250.50).", example: "380", blank: "0 on a new product.", update: "Blank keeps the current price." },
  selling_price: { required: "no", what: "The price the customer pays for one unit, including tax. The price before tax and the profit % are worked out from it.", format: "A number, 0 or more, tax included.", example: "450", blank: "0 on a new product — set it before selling.", update: "Blank keeps the current price." },
  alert_qty: { required: "no", what: "When stock falls to this quantity or below, the product shows as low stock.", format: "A number, 0 or more.", example: "5", blank: "No low-stock alert.", update: "Blank keeps the current value." },
  manage_stock: { required: "no", what: "Whether the app keeps a stock count for this item. Say no for services and labour.", format: "yes / no (also y / n, true / false, 1 / 0).", example: "yes", blank: "yes — stock is tracked.", update: "Blank keeps the setting. Changing to no fails if the product still has stock." },
  opening_qty: { required: "no", what: "How many you already have in hand. Added as one opening-stock entry at the location you pick, at the purchase price.", format: "A number, 0 or more. Only for new products that track stock; pick the location on the page.", example: "20", blank: "No opening stock.", update: "Ignored — use Inventory › Adjustments for existing products." },
  description: { required: "no", what: "Longer notes about the product.", format: "Text, up to 500 characters.", example: "Long grain", blank: "No description.", update: "Blank keeps the current description." },
};
