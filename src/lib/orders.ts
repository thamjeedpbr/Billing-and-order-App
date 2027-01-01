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

/**
 * Where an open order stands at the counter (docs/43 §3.3), on both POS screens: still being made, or ready; settled =
 * paid in full, or billed on credit. An order that is not settled can't be completed.
 */
export type CounterState = "preparing" | "preparing_paid" | "ready" | "ready_paid";
export type CounterOrder = { type: string; status: string; kitchenStatus: string | null; grandTotal: string; paidTotal: string; /** no kitchen items, billed before it was marked ready */ counterPreparing?: boolean | null };
export function counterState(o: CounterOrder): CounterState {
  const billed = isBilled(o.type, o.status);
  const ready = !o.counterPreparing && (o.status === "ready" || o.kitchenStatus === "ready" || o.kitchenStatus === "served" || (billed && isKitchenDone(o.kitchenStatus)));
  const settled = billed || Number(o.grandTotal) - Number(o.paidTotal) <= 0.005;
  return ready ? (settled ? "ready_paid" : "ready") : settled ? "preparing_paid" : "preparing";
}

/** Items, prices and discounts of an order can still be changed on the POS (order-edit.ts): accepted and not billed. */
export const canEditOrder = (o: { type: string; status: string }) => o.type === "sales_order" && (o.status === "confirmed" || o.status === "ready");
