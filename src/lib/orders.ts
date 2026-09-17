/**
 * Order state rules shared by the server and the POS/board screens (plain functions, safe in client bundles).
 * SQL twins live in services/sales-orders.ts (BILLED / KITCHEN_DONE) — keep them in step.
 */

/** Kitchen finished, or nothing needed cooking. */
export const isKitchenDone = (kitchenStatus: string | null | undefined) =>
  kitchenStatus == null || kitchenStatus === "ready" || kitchenStatus === "served";

/** The customer has an invoice: a final POS sale, or a sales order that has been invoiced. */
export const isBilled = (type: string, status: string) =>
  (type === "sale" && status === "final") || (type === "sales_order" && status === "invoiced");
