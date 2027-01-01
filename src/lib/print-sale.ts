/**
 * Open a sale's print view (app/(print)/print/doc/[kind]/[id]): POS bills as the 80 mm receipt in a narrow window, table-view
 * invoices as an A4 page in a page-sized one. `format` forces one layout regardless of where the sale was made.
 */
export type SalePrintFormat = "receipt" | "a4";

export const defaultPrintFormat = (sale: { subType?: string | null; tokenNo?: number | string | null; orderType?: string | null }): SalePrintFormat =>
  sale.subType === "pos" || sale.tokenNo || sale.orderType ? "receipt" : "a4";

/** An order changed after it was taken: every slip again, marked CHANGED, or only the customer's when nothing changed for the kitchen. */
export type ChangedOrder = "all" | "bill" | null;

/**
 * `autoClose`: the window was not asked for by a tap on Print (the counter prints after each bill), so it closes itself
 * once the receipt has gone to the printer. Returns false when the window was blocked (a pop-up blocker).
 */
export function openSalePrint(id: number, format: SalePrintFormat, force = false, autoClose = false, preview = false, newOrder = false, changed: ChangedOrder = null): boolean {
  // `preview`: the receipt is shown and waits for a tap on Print (POS "Show print preview")
  const q = [force ? `format=${format}` : "", autoClose ? "auto=1" : "", preview ? "preview=1" : "", newOrder ? "new=1" : "", changed ? `changed=${changed}` : ""].filter(Boolean).join("&");
  const url = `/print/doc/sale/${id}${q ? `?${q}` : ""}`;
  return window.open(url, "_blank", format === "a4" ? "width=940,height=1000" : "width=420,height=700") != null;
}
