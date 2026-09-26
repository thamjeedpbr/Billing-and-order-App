/**
 * Open a sale's print view (app/(print)/print/sales/[id]): POS bills as the 80 mm receipt in a narrow window, table-view
 * invoices as an A4 page in a page-sized one. `format` forces one layout regardless of where the sale was made.
 */
export type SalePrintFormat = "receipt" | "a4";

export const defaultPrintFormat = (sale: { subType?: string | null; tokenNo?: number | string | null; orderType?: string | null }): SalePrintFormat =>
  sale.subType === "pos" || sale.tokenNo || sale.orderType ? "receipt" : "a4";

export function openSalePrint(id: number, format: SalePrintFormat, force = false) {
  const url = `/print/sales/${id}${force ? `?format=${format}` : ""}`;
  window.open(url, "_blank", format === "a4" ? "width=940,height=1000" : "width=420,height=700");
}
